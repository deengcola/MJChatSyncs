import type { SupabaseClient } from '@supabase/supabase-js'
import type { CountryCode } from 'libphonenumber-js/min'
import { getDefaultPhoneCountry, validatePhone } from '@/lib/phone/normalize'

export interface ImportRow {
  /** 1-based line number in the CSV file (header is line 1). */
  line: number
  phone: string
  name?: string
  email?: string
  company?: string
}

export interface SkippedRow {
  line: number
  phone: string
  reason: string
}

export interface ImportSummary {
  created: number
  updated: number
  unchanged: number
  skipped: SkippedRow[]
}

type Field = 'name' | 'email' | 'company'
const FIELDS: Field[] = ['name', 'email', 'company']
const CHUNK = 200

function clean(v: string | undefined): string | undefined {
  const t = v?.replace(/["']/g, '').trim()
  return t ? t : undefined
}

function splitCsvLine(line: string): string[] {
  const values: string[] = []
  let current = ''
  let inQuotes = false
  for (const char of line) {
    if (char === '"') inQuotes = !inQuotes
    else if (char === ',' && !inQuotes) {
      values.push(current.trim())
      current = ''
    } else current += char
  }
  values.push(current.trim())
  return values
}

/** Parse a contacts CSV. Needs a "phone" header; name/email/company optional. */
export function parseContactsCsv(text: string): { rows: ImportRow[]; error?: string } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const headers = splitCsvLine(lines[0] ?? '').map((h) => h.replace(/["']/g, '').trim().toLowerCase())
  const idx = (h: string) => headers.indexOf(h)
  if (idx('phone') === -1) return { rows: [], error: 'The CSV needs a "phone" column header.' }

  const rows: ImportRow[] = []
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue
    const v = splitCsvLine(lines[i])
    const at = (h: string) => (idx(h) >= 0 ? clean(v[idx(h)]) : undefined)
    rows.push({ line: i + 1, phone: at('phone') ?? '', name: at('name'), email: at('email'), company: at('company') })
  }
  return { rows }
}

/**
 * Validate and normalise phones. Invalid numbers and repeats of a number
 * earlier in the same file are skipped with a reason; nothing is guessed.
 */
export function prepareImport(
  rows: ImportRow[],
  country: CountryCode = getDefaultPhoneCountry(),
): { valid: ImportRow[]; skipped: SkippedRow[] } {
  const valid: ImportRow[] = []
  const skipped: SkippedRow[] = []
  const firstLine = new Map<string, number>()
  for (const row of rows) {
    const r = validatePhone(row.phone, country)
    if (!r.ok) {
      skipped.push({ line: row.line, phone: row.phone, reason: r.message })
      continue
    }
    const seen = firstLine.get(r.phone)
    if (seen !== undefined) {
      skipped.push({ line: row.line, phone: row.phone, reason: `Same number as line ${seen}` })
      continue
    }
    firstLine.set(r.phone, row.line)
    valid.push({ ...row, phone: r.phone })
  }
  return { valid, skipped }
}

type Existing = { id: string; phone: string } & Partial<Record<Field, string | null>>

function patchFor(existing: Existing, row: ImportRow): Partial<Record<Field, string>> {
  const patch: Partial<Record<Field, string>> = {}
  for (const f of FIELDS) {
    const v = row[f]
    if (v && v !== existing[f]) patch[f] = v
  }
  return patch
}

/**
 * Import contacts for `userId`. Phones are stored canonically, so a row whose
 * number already exists (e.g. "+27 82 123 4567" vs WhatsApp's "27821234567")
 * updates that contact (non-empty CSV fields win) instead of creating a second.
 */
export async function importContacts(
  db: SupabaseClient,
  userId: string,
  rows: ImportRow[],
  country: CountryCode = getDefaultPhoneCountry(),
): Promise<ImportSummary> {
  const { valid, skipped } = prepareImport(rows, country)
  const summary: ImportSummary = { created: 0, updated: 0, unchanged: 0, skipped }

  const update = async (existing: Existing, row: ImportRow) => {
    const patch = patchFor(existing, row)
    if (Object.keys(patch).length === 0) {
      summary.unchanged++
      return
    }
    const { error } = await db.from('contacts').update(patch).eq('id', existing.id)
    if (error) summary.skipped.push({ line: row.line, phone: row.phone, reason: error.message })
    else summary.updated++
  }

  for (let i = 0; i < valid.length; i += CHUNK) {
    const chunk = valid.slice(i, i + CHUNK)
    const { data: found, error: findError } = await db
      .from('contacts')
      .select('id, phone, name, email, company')
      .eq('user_id', userId)
      .in('phone', chunk.map((r) => r.phone))
    if (findError) throw findError

    const byPhone = new Map((found as Existing[] | null ?? []).map((c) => [c.phone, c]))
    const toInsert: ImportRow[] = []
    for (const row of chunk) {
      const existing = byPhone.get(row.phone)
      if (existing) await update(existing, row)
      else toInsert.push(row)
    }
    if (toInsert.length === 0) continue

    const record = (r: ImportRow) => ({
      user_id: userId,
      phone: r.phone,
      name: r.name ?? null,
      email: r.email ?? null,
      company: r.company ?? null,
    })
    const { error: batchError } = await db.from('contacts').insert(toInsert.map(record))
    if (!batchError) {
      summary.created += toInsert.length
      continue
    }
    // Batch failed (e.g. a contact was created meanwhile): go row by row.
    for (const row of toInsert) {
      const { error } = await db.from('contacts').insert(record(row))
      if (!error) {
        summary.created++
        continue
      }
      if (error.code === '23505') {
        const { data: existing } = await db
          .from('contacts')
          .select('id, phone, name, email, company')
          .eq('user_id', userId)
          .eq('phone', row.phone)
          .maybeSingle()
        if (existing) {
          await update(existing as Existing, row)
          continue
        }
      }
      summary.skipped.push({ line: row.line, phone: row.phone, reason: error.message })
    }
  }

  summary.skipped.sort((a, b) => a.line - b.line)
  return summary
}
