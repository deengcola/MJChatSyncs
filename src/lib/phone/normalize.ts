/**
 * Canonical phone handling for contacts.
 *
 * Storage format: digits only, international, no "+" (Meta's wa_id), e.g.
 * "27821234567". Every write to and lookup on contacts.phone goes through
 * normalizePhone(), so "+27 82 123 4567", "082 123 4567" and the WhatsApp
 * wa_id all map to the same contact.
 *
 * Pure (no Node APIs), so it's safe in client components too.
 */
import {
  parsePhoneNumberFromString,
  getCountryCallingCode,
  isSupportedCountry,
  type CountryCode,
  type PhoneNumber,
} from 'libphonenumber-js/min'

const FALLBACK_COUNTRY: CountryCode = 'ZA'

/**
 * Exact national-number lengths where the library's metadata is looser than
 * reality (it accepts 7-12 digit "+27 82…" numbers). Kept in step with
 * public.normalize_phone() in migration 041.
 */
const FIXED_NATIONAL_LENGTH: Record<string, number> = { '27': 9 }

function fitsFixedLength(p: PhoneNumber): boolean {
  const len = FIXED_NATIONAL_LENGTH[p.countryCallingCode]
  return len === undefined || p.nationalNumber.length === len
}

/**
 * Default country for numbers typed in local format (leading 0).
 * Set NEXT_PUBLIC_DEFAULT_PHONE_COUNTRY (ISO 3166 alpha-2, e.g. "ZA", "GB").
 * It's inlined at build time, so the server and the browser always agree.
 */
export function getDefaultPhoneCountry(): CountryCode {
  const raw = (process.env.NEXT_PUBLIC_DEFAULT_PHONE_COUNTRY || '').trim().toUpperCase()
  return raw && isSupportedCountry(raw) ? (raw as CountryCode) : FALLBACK_COUNTRY
}

export type PhoneValidationReason =
  | 'empty'
  | 'invalid_characters'
  | 'not_a_phone_number'

export type PhoneNormalizeResult =
  | { ok: true; phone: string }
  | { ok: false; reason: PhoneValidationReason; message: string }

const MESSAGES: Record<PhoneValidationReason, string> = {
  empty: 'Phone number is empty',
  invalid_characters: 'Phone number contains letters or symbols',
  not_a_phone_number: 'Not a valid phone number (check the digits and country code)',
}

function fail(reason: PhoneValidationReason): PhoneNormalizeResult {
  return { ok: false, reason, message: MESSAGES[reason] }
}

/** Like normalizePhone, but says why a number was rejected. */
export function validatePhone(
  input: string | null | undefined,
  defaultCountry: CountryCode = getDefaultPhoneCountry(),
): PhoneNormalizeResult {
  const trimmed = (input ?? '').trim()
  if (!trimmed) return fail('empty')
  // Formatting characters people type or paste: spaces, - . ( ) / and a "+".
  if (!/^[+\d\s\-.()/\u00a0]+$/.test(trimmed)) return fail('invalid_characters')

  let s = trimmed.replace(/[\s\-.()/\u00a0]/g, '')
  if (s.startsWith('00')) s = '+' + s.slice(2)
  if (s.lastIndexOf('+') > 0) return fail('invalid_characters')
  const digits = s.replace(/^\+/, '')
  if (!digits) return fail('not_a_phone_number')
  if (!/^\d+$/.test(digits)) return fail('invalid_characters')

  const candidates: (PhoneNumber | undefined)[] = []
  if (s.startsWith('+')) {
    candidates.push(parsePhoneNumberFromString(s))
  } else if (digits.startsWith('0')) {
    candidates.push(parsePhoneNumberFromString(digits, defaultCountry))
  } else {
    // Bare digits: usually already international (a wa_id or a pasted
    // "27821234567"), sometimes a local number typed without its 0.
    candidates.push(parsePhoneNumberFromString('+' + digits))
    candidates.push(parsePhoneNumberFromString(digits, defaultCountry))
  }

  // Home-country numbers must fit the numbering plan exactly (catches a
  // digit too many or too few). Foreign numbers only need a plausible
  // length, since metadata lags new or reserved ranges (e.g. UK 07700 900…).
  const homeCode = getCountryCallingCode(defaultCountry)
  const parsed = candidates.filter(
    (p): p is PhoneNumber => p !== undefined && fitsFixedLength(p),
  )
  const best =
    parsed.find((p) => p.isValid()) ??
    parsed.find((p) => p.isPossible() && p.countryCallingCode !== homeCode)
  if (!best) return fail('not_a_phone_number')
  return { ok: true, phone: best.number.slice(1) }
}

/**
 * Canonical storage form ("27821234567"), or null when the input isn't a
 * plausible phone number.
 */
export function normalizePhone(
  input: string | null | undefined,
  defaultCountry: CountryCode = getDefaultPhoneCountry(),
): string | null {
  const r = validatePhone(input, defaultCountry)
  return r.ok ? r.phone : null
}

/** Human-readable form for the UI: "27821234567" → "+27 82 123 4567". */
export function formatPhoneForDisplay(stored: string | null | undefined): string {
  if (!stored) return ''
  const digits = stored.replace(/\D/g, '')
  if (!digits) return stored
  const p = parsePhoneNumberFromString('+' + digits)
  return p ? p.formatInternational() : stored
}

/**
 * Digits to use in a "phone contains" search against canonical storage.
 * "082 123" → "82123" (drops the local trunk 0 so it matches "2782123…");
 * "+27 82" → "2782". Returns null when the query has no digits.
 */
export function phoneSearchDigits(query: string): string | null {
  let digits = query.replace(/\D/g, '')
  if (!digits) return null
  if (digits.startsWith('00')) digits = digits.slice(2)
  else if (digits.startsWith('0')) digits = digits.slice(1)
  return digits || null
}
