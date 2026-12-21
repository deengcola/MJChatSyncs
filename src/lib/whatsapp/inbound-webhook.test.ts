import crypto from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@supabase/supabase-js', async () => {
  const { fakeDb } = await import('@/test/fake-supabase')
  return { createClient: () => fakeDb }
})
vi.mock('@/lib/flows/engine', () => ({
  dispatchInboundToFlows: vi.fn(async () => ({ consumed: false })),
}))
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: vi.fn(async () => {}),
}))
vi.mock('@/services/ai/engine', () => ({
  dispatchAIReply: vi.fn(async () => ({})),
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  getMediaUrl: vi.fn(),
  downloadMedia: vi.fn(),
}))

import { fakeDb } from '@/test/fake-supabase'
import { encrypt } from '@/lib/whatsapp/encryption'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { syncRepo } from '@/repositories'
import { importContacts } from '@/lib/contacts/import'
import type { SupabaseClient } from '@supabase/supabase-js'
import { POST } from '@/app/api/whatsapp/webhook/route'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const PHONE_NUMBER_ID = '111111111111111'
const SENDER = '27820000001'

function inboundPayload(messageId: string, text: string) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '27110000000', phone_number_id: PHONE_NUMBER_ID },
              contacts: [{ profile: { name: 'Test Customer' }, wa_id: SENDER }],
              messages: [
                {
                  from: SENDER,
                  id: messageId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  }
}

function signedRequest(body: unknown): Request {
  const raw = JSON.stringify(body)
  const sig =
    'sha256=' +
    crypto.createHmac('sha256', process.env.META_APP_SECRET!).update(raw).digest('hex')
  return new Request('http://localhost/api/whatsapp/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
    body: raw,
  })
}

const count = (table: string) => fakeDb.rows(table).length

function createdContactTriggers(): number {
  return vi
    .mocked(runAutomationsForTrigger)
    .mock.calls.filter(([input]) => input.triggerType === 'new_contact_created').length
}

describe('inbound WhatsApp webhook (Supabase only, no MongoDB)', () => {
  beforeEach(() => {
    fakeDb.reset()
    delete process.env.MONGODB_URI
    fakeDb.rows('whatsapp_config').push({
      id: 'cfg-1',
      user_id: USER_ID,
      phone_number_id: PHONE_NUMBER_ID,
      access_token: encrypt('test-access-token'),
    })
  })

  it('saves the first message end to end, then reuses the contact for the next one', async () => {
    const errors = vi.spyOn(console, 'error')

    const res1 = await POST(signedRequest(inboundPayload('wamid.1', 'Hello')))
    expect(res1.status).toBe(200)
    await vi.waitFor(() => expect(count('messages')).toBe(1))

    expect(count('contacts')).toBe(1)
    expect(count('conversations')).toBe(1)
    const contact = fakeDb.rows('contacts')[0]
    expect(contact).toMatchObject({ user_id: USER_ID, phone: SENDER, name: 'Test Customer' })
    const conversation = fakeDb.rows('conversations')[0]
    expect(conversation).toMatchObject({
      contact_id: contact.id,
      last_message_text: 'Hello',
      unread_count: 1,
    })
    expect(fakeDb.rows('messages')[0]).toMatchObject({
      conversation_id: conversation.id,
      sender_type: 'customer',
      content_text: 'Hello',
      message_id: 'wamid.1',
    })
    await vi.waitFor(() => expect(createdContactTriggers()).toBe(1))

    const res2 = await POST(signedRequest(inboundPayload('wamid.2', 'Second')))
    expect(res2.status).toBe(200)
    await vi.waitFor(() => expect(count('messages')).toBe(2))

    expect(count('contacts')).toBe(1)
    expect(count('conversations')).toBe(1)
    expect(fakeDb.rows('conversations')[0]).toMatchObject({ last_message_text: 'Second', unread_count: 2 })
    // new_contact_created fired for the first message only
    expect(createdContactTriggers()).toBe(1)

    // No MongoDB noise and no contact-sync failures
    const logged = errors.mock.calls.map((c) => String(c[0]))
    expect(logged.filter((m) => m.includes('MongoDB') || m.includes('syncing contact'))).toEqual([])
  })

  it('attaches a message to a contact imported in local format', async () => {
    const summary = await importContacts(
      fakeDb as unknown as SupabaseClient,
      USER_ID,
      [{ line: 2, phone: '082 000 0001', name: 'Imported Customer' }],
      'ZA',
    )
    expect(summary.created).toBe(1)
    const imported = fakeDb.rows('contacts')[0]
    expect(imported.phone).toBe(SENDER) // 27820000001, same as Meta's wa_id

    const res = await POST(signedRequest(inboundPayload('wamid.local', 'Hi from WhatsApp')))
    expect(res.status).toBe(200)
    await vi.waitFor(() => expect(count('messages')).toBe(1))

    expect(count('contacts')).toBe(1)
    expect(fakeDb.rows('conversations')[0]).toMatchObject({ contact_id: imported.id })
    // The imported name is kept, and no "new contact" automation fires
    expect(fakeDb.rows('contacts')[0].name).toBe('Imported Customer')
    expect(createdContactTriggers()).toBe(0)
  })

  it('rejects unsigned webhooks without touching the database', async () => {
    const req = new Request('http://localhost/api/whatsapp/webhook', {
      method: 'POST',
      body: JSON.stringify(inboundPayload('wamid.x', 'spoof')),
    })
    const res = await POST(req)
    expect(res.status).toBe(401)
    expect(count('contacts')).toBe(0)
  })
})

describe('SyncRepository.syncLead', () => {
  beforeEach(() => fakeDb.reset())

  it('matches the same person typed in different formats', async () => {
    const a = await syncRepo.syncLead(USER_ID, { phone: '+27 82 000 0001' })
    const b = await syncRepo.syncLead(USER_ID, { phone: '082 000 0001' })
    const c = await syncRepo.syncLead(USER_ID, { phone: SENDER })
    expect([a.wasCreated, b.wasCreated, c.wasCreated]).toEqual([true, false, false])
    expect(new Set([a.contact.id, b.contact.id, c.contact.id]).size).toBe(1)
    expect(a.contact.phone).toBe(SENDER)
  })

  it('rejects a phone that is not a number', async () => {
    await expect(syncRepo.syncLead(USER_ID, { phone: 'unknown' })).rejects.toThrow(/letters or symbols/)
  })

  it('reports wasCreated only for the inserting call', async () => {
    const first = await syncRepo.syncLead(USER_ID, { phone: SENDER, name: 'A' })
    const second = await syncRepo.syncLead(USER_ID, { phone: SENDER, name: 'B' })
    expect(first.wasCreated).toBe(true)
    expect(second.wasCreated).toBe(false)
    expect(second.contact.id).toBe(first.contact.id)
    expect(count('contacts')).toBe(1)
  })

  it('backfills a missing name on an existing contact', async () => {
    await syncRepo.syncLead(USER_ID, { phone: SENDER })
    const again = await syncRepo.syncLead(USER_ID, { phone: SENDER, name: 'Named' })
    expect(again.wasCreated).toBe(false)
    expect(again.contact.name).toBe('Named')
  })

  it('throws (instead of returning null) when the unique index is missing', async () => {
    fakeDb.contactsUniqueIndex = false
    await expect(syncRepo.syncLead(USER_ID, { phone: SENDER })).rejects.toMatchObject({ code: '42P10' })
  })
})
