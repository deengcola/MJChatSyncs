/**
 * Minimal in-memory stand-in for the supabase-js query builder, covering the
 * calls the inbound WhatsApp path makes. Enforces the contacts (user_id, phone)
 * unique index from migration 040; set `contactsUniqueIndex = false` to
 * reproduce production before that migration (Postgres error 42P10).
 */
import crypto from 'node:crypto'

type Row = Record<string, unknown>
type Result = { data: unknown; error: { code: string; message: string } | null; count?: number | null }

const DEFAULTS: Record<string, () => Row> = {
  conversations: () => ({ status: 'open', unread_count: 0, last_message_text: null, last_message_at: null }),
  messages: () => ({ status: 'sent', content_type: 'text' }),
}

export class FakeSupabase {
  tables: Record<string, Row[]> = {}
  contactsUniqueIndex = true

  rows(table: string): Row[] {
    return (this.tables[table] ??= [])
  }

  from(table: string) {
    return new FakeQuery(this, table)
  }

  reset() {
    this.tables = {}
    this.contactsUniqueIndex = true
  }
}

class FakeQuery implements PromiseLike<Result> {
  private op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select'
  private payload: Row[] = []
  private patch: Row = {}
  private upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {}
  private filters: ((r: Row) => boolean)[] = []
  private orderBy: { col: string; asc: boolean } | null = null
  private max: number | null = null
  private mode: 'many' | 'single' | 'maybeSingle' = 'many'
  private head = false
  private wantCount = false

  constructor(private db: FakeSupabase, private table: string) {}

  select(_cols?: string, opts?: { count?: string; head?: boolean }) {
    if (opts?.head) this.head = true
    if (opts?.count) this.wantCount = true
    return this
  }
  insert(rows: Row | Row[]) {
    this.op = 'insert'
    this.payload = Array.isArray(rows) ? rows : [rows]
    return this
  }
  upsert(rows: Row | Row[], opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
    this.op = 'upsert'
    this.payload = Array.isArray(rows) ? rows : [rows]
    this.upsertOpts = opts
    return this
  }
  update(patch: Row) {
    this.op = 'update'
    this.patch = patch
    return this
  }
  delete() {
    this.op = 'delete'
    return this
  }
  eq(col: string, val: unknown) {
    if (!col.includes('.')) this.filters.push((r) => r[col] === val)
    return this
  }
  neq(col: string, val: unknown) {
    this.filters.push((r) => r[col] !== val)
    return this
  }
  in(col: string, vals: unknown[]) {
    this.filters.push((r) => vals.includes(r[col]))
    return this
  }
  is(col: string, val: unknown) {
    this.filters.push((r) => (r[col] ?? null) === val)
    return this
  }
  not() {
    return this
  }
  gte() {
    return this
  }
  order(col: string, opts?: { ascending?: boolean }) {
    this.orderBy = { col, asc: opts?.ascending ?? true }
    return this
  }
  limit(n: number) {
    this.max = n
    return this
  }
  single() {
    this.mode = 'single'
    return this
  }
  maybeSingle() {
    this.mode = 'maybeSingle'
    return this
  }

  then<A = Result, B = never>(
    onOk?: ((v: Result) => A | PromiseLike<A>) | null,
    onErr?: ((e: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve(this.exec()).then(onOk, onErr)
  }

  private matches(): Row[] {
    let rows = this.db.rows(this.table).filter((r) => this.filters.every((f) => f(r)))
    if (this.orderBy) {
      const { col, asc } = this.orderBy
      rows = [...rows].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1))
    }
    if (this.max != null) rows = rows.slice(0, this.max)
    return rows
  }

  private withDefaults(row: Row): Row {
    return {
      id: crypto.randomUUID(),
      created_at: new Date(Date.now() + this.db.rows(this.table).length).toISOString(),
      ...(DEFAULTS[this.table]?.() ?? {}),
      ...row,
    }
  }

  private contactConflict(row: Row): Row | undefined {
    if (this.table !== 'contacts' || !this.db.contactsUniqueIndex) return undefined
    return this.db.rows('contacts').find((r) => r.user_id === row.user_id && r.phone === row.phone)
  }

  private exec(): Result {
    let out: Row[]
    switch (this.op) {
      case 'select':
        out = this.matches()
        break
      case 'insert': {
        // Atomic like Postgres: one conflict (with the table or within the
        // batch) rejects the whole statement.
        const keys = new Set<string>()
        for (const row of this.payload) {
          const key = `${row.user_id}|${row.phone}`
          if (this.contactConflict(row) || (this.table === 'contacts' && this.db.contactsUniqueIndex && keys.has(key))) {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "contacts_user_id_phone_key"' } }
          }
          keys.add(key)
        }
        out = this.payload.map((row) => this.withDefaults(row))
        this.db.rows(this.table).push(...out)
        break
      }
      case 'upsert': {
        const target = this.upsertOpts.onConflict ?? 'id'
        if (this.table === 'contacts' && target === 'user_id,phone' && !this.db.contactsUniqueIndex) {
          return { data: null, error: { code: '42P10', message: 'there is no unique or exclusion constraint matching the ON CONFLICT specification' } }
        }
        out = []
        for (const row of this.payload) {
          const existing = this.contactConflict(row)
          if (existing) {
            if (!this.upsertOpts.ignoreDuplicates) {
              Object.assign(existing, row)
              out.push(existing)
            }
            continue
          }
          const r = this.withDefaults(row)
          this.db.rows(this.table).push(r)
          out.push(r)
        }
        break
      }
      case 'update':
        out = this.matches()
        for (const r of out) Object.assign(r, this.patch)
        break
      case 'delete': {
        const gone = new Set(this.matches())
        this.db.tables[this.table] = this.db.rows(this.table).filter((r) => !gone.has(r))
        out = [...gone]
        break
      }
    }

    const count = this.wantCount ? out.length : null
    if (this.head) return { data: null, error: null, count }
    if (this.mode === 'many') return { data: out, error: null, count }
    if (out.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows returned' } }
    if (out.length === 0) {
      return this.mode === 'single'
        ? { data: null, error: { code: 'PGRST116', message: 'no rows returned' } }
        : { data: null, error: null }
    }
    return { data: out[0], error: null }
  }
}

/** Shared instance for vi.mock('@supabase/supabase-js') factories. */
export const fakeDb = new FakeSupabase()
