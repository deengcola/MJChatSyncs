import { beforeEach, describe, expect, it } from 'vitest'
import { FakeSupabase } from '@/test/fake-supabase'
import type { SupabaseClient } from '@supabase/supabase-js'
import { importContacts, parseContactsCsv, prepareImport } from './import'

const USER = '00000000-0000-4000-8000-000000000001'

describe('parseContactsCsv', () => {
  it('keeps line numbers, including rows with an empty phone', () => {
    const { rows, error } = parseContactsCsv(
      'name,phone,email\n"Smith, J","+27 82 123 4567",j@x.test\nNo Phone,,\n\nBob,082 999 0000,\n',
    )
    expect(error).toBeUndefined()
    expect(rows).toEqual([
      { line: 2, phone: '+27 82 123 4567', name: 'Smith, J', email: 'j@x.test', company: undefined },
      { line: 3, phone: '', name: 'No Phone', email: undefined, company: undefined },
      { line: 5, phone: '082 999 0000', name: 'Bob', email: undefined, company: undefined },
    ])
  })

  it('requires a phone column', () => {
    expect(parseContactsCsv('name,email\nA,a@x.test').error).toMatch(/phone/)
  })
})

describe('prepareImport', () => {
  it('reports invalid and repeated numbers per row', () => {
    const { valid, skipped } = prepareImport(
      [
        { line: 2, phone: '082 123 4567' },
        { line: 3, phone: 'not a number' },
        { line: 4, phone: '+27 82 123 4567' },
        { line: 5, phone: '' },
        { line: 6, phone: '123' },
      ],
      'ZA',
    )
    expect(valid.map((r) => [r.line, r.phone])).toEqual([[2, '27821234567']])
    expect(skipped).toEqual([
      { line: 3, phone: 'not a number', reason: expect.stringMatching(/letters or symbols/) },
      { line: 4, phone: '+27 82 123 4567', reason: 'Same number as line 2' },
      { line: 5, phone: '', reason: 'Phone number is empty' },
      { line: 6, phone: '123', reason: expect.stringMatching(/Not a valid phone number/) },
    ])
  })
})

describe('importContacts', () => {
  let db: FakeSupabase
  const client = () => db as unknown as SupabaseClient

  beforeEach(() => {
    db = new FakeSupabase()
  })

  it('updates the WhatsApp contact instead of creating a second one', async () => {
    db.rows('contacts').push({
      id: 'wa-contact',
      user_id: USER,
      phone: '27821234567',
      name: 'WhatsApp Name',
      email: null,
      company: null,
    })

    const summary = await importContacts(
      client(),
      USER,
      [{ line: 2, phone: '+27 82 123 4567', name: 'Jane Customer', company: 'Acme' }],
      'ZA',
    )

    expect(summary).toEqual({ created: 0, updated: 1, unchanged: 0, skipped: [] })
    expect(db.rows('contacts')).toHaveLength(1)
    expect(db.rows('contacts')[0]).toMatchObject({
      id: 'wa-contact',
      phone: '27821234567',
      name: 'Jane Customer',
      company: 'Acme',
      email: null,
    })
  })

  it('creates new contacts in canonical form and skips bad rows', async () => {
    const summary = await importContacts(
      client(),
      USER,
      [
        { line: 2, phone: '082 123 4567', name: 'A' },
        { line: 3, phone: '+44 7700 900123', name: 'B' },
        { line: 4, phone: 'garbage' },
      ],
      'ZA',
    )
    expect(summary.created).toBe(2)
    expect(summary.skipped.map((s) => s.line)).toEqual([4])
    expect(db.rows('contacts').map((c) => c.phone).sort()).toEqual(['27821234567', '447700900123'])
  })

  it('leaves existing values alone when the CSV cell is empty', async () => {
    db.rows('contacts').push({ id: 'c1', user_id: USER, phone: '27821234567', name: 'Keep', email: 'k@x.test' })
    const summary = await importContacts(client(), USER, [{ line: 2, phone: '0821234567' }], 'ZA')
    expect(summary).toMatchObject({ created: 0, updated: 0, unchanged: 1 })
    expect(db.rows('contacts')[0]).toMatchObject({ name: 'Keep', email: 'k@x.test' })
  })

  it('does not match another user’s contact', async () => {
    db.rows('contacts').push({ id: 'other', user_id: 'someone-else', phone: '27821234567' })
    const summary = await importContacts(client(), USER, [{ line: 2, phone: '0821234567' }], 'ZA')
    expect(summary.created).toBe(1)
    expect(db.rows('contacts')).toHaveLength(2)
  })
})
