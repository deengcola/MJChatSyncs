import { SupabaseClient } from '@supabase/supabase-js';
import { Contact } from '@/types';
import { validatePhone } from '@/lib/phone/normalize';

export interface SyncLeadInput {
  phone: string;
  name?: string | null;
}

export interface SyncLeadResult {
  contact: Contact;
  /** True only when this call inserted the row (drives new_contact_created). */
  wasCreated: boolean;
}

export class SyncRepository {
  private client: SupabaseClient;
  constructor(client: SupabaseClient) { this.client = client; }

  /**
   * Find or create the contact for (userId, phone). The phone is normalised
   * to canonical form first (src/lib/phone/normalize.ts).
   *
   * INSERT ... ON CONFLICT (user_id, phone) DO NOTHING RETURNING * returns the
   * row only when it was inserted, so `wasCreated` is exact even when two
   * webhooks for a new number race. Needs the unique index from migration 040.
   * Throws on any database error instead of returning null.
   */
  async syncLead(userId: string, lead: SyncLeadInput): Promise<SyncLeadResult> {
    const checked = validatePhone(lead.phone);
    if (!checked.ok) {
      throw new Error(`syncLead: ${checked.message}: ${JSON.stringify(lead.phone ?? '')}`);
    }
    const phone = checked.phone;
    const name = lead.name?.trim() || null;

    const { data: inserted, error: insertError } = await this.client
      .from('contacts')
      .upsert(
        { user_id: userId, phone, name },
        { onConflict: 'user_id,phone', ignoreDuplicates: true },
      )
      .select();

    if (insertError) throw insertError;
    if (inserted && inserted.length > 0) {
      return { contact: inserted[0] as Contact, wasCreated: true };
    }

    const { data: existing, error: selectError } = await this.client
      .from('contacts')
      .select('*')
      .eq('user_id', userId)
      .eq('phone', phone)
      .single();

    if (selectError) throw selectError;

    let contact = existing as Contact;
    if (!contact.name && name) {
      const { data: updated, error: updateError } = await this.client
        .from('contacts')
        .update({ name })
        .eq('id', contact.id)
        .select()
        .single();
      if (updateError) {
        console.warn('[SyncRepository] could not backfill contact name:', updateError.message);
      } else if (updated) {
        contact = updated as Contact;
      }
    }

    return { contact, wasCreated: false };
  }
}
