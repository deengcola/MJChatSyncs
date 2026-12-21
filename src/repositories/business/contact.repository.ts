import { SupabaseClient } from '@supabase/supabase-js';
import { SupabaseRepository } from '../supabase.repository';
import { Contact } from '@/types';
import { normalizePhone } from '@/lib/phone/normalize';

export class ContactRepository extends SupabaseRepository<Contact> {
  constructor(client: SupabaseClient) {
    super(client, 'contacts');
  }

  /** Exact lookup on the canonical phone (see src/lib/phone/normalize.ts). */
  async findByPhone(userId: string, phone: string): Promise<Contact | null> {
    const canonical = normalizePhone(phone);
    if (!canonical) return null;
    const { data, error } = await this.client
      .from(this.tableName)
      .select('*')
      .eq('user_id', userId)
      .eq('phone', canonical)
      .maybeSingle();

    if (error) {
      console.error(`[ContactRepository] findByPhone failed:`, error);
      throw error;
    }
    return (data as Contact) || null;
  }
}
