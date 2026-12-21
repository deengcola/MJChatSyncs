import { afterEach, describe, expect, it } from 'vitest'
import {
  formatPhoneForDisplay,
  getDefaultPhoneCountry,
  normalizePhone,
  phoneSearchDigits,
  validatePhone,
} from './normalize'

describe('normalizePhone (default country ZA)', () => {
  it.each([
    ['+27 82 123 4567', '27821234567'],
    ['082 123 4567', '27821234567'],
    ['0027821234567', '27821234567'],
    ['27821234567', '27821234567'],
    ['(082) 123-4567', '27821234567'],
    ['27-82-123-4567', '27821234567'],
    ['082.123.4567', '27821234567'],
    ['+27 (0)82 123 4567', '27821234567'],
    ['  0821234567  ', '27821234567'],
    ['821234567', '27821234567'],
    ['012 345 6789', '27123456789'],
    ['+44 7700 900123', '447700900123'],
    ['447700900123', '447700900123'],
    ['+1 415 555 2671', '14155552671'],
    ['0014155552671', '14155552671'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizePhone(input, 'ZA')).toBe(expected)
  })

  it.each([
    ['hello', 'invalid_characters'],
    ['082 CALL ME', 'invalid_characters'],
    ['', 'empty'],
    ['   ', 'empty'],
    ['123', 'not_a_phone_number'],
    ['+27 82 123', 'not_a_phone_number'],
    ['27 82 123 45678', 'not_a_phone_number'],
    ['00', 'not_a_phone_number'],
    ['+2782123+4567', 'invalid_characters'],
  ])('rejects %j (%s)', (input, reason) => {
    expect(normalizePhone(input, 'ZA')).toBeNull()
    const r = validatePhone(input, 'ZA')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe(reason)
  })

  it('handles null and undefined', () => {
    expect(normalizePhone(null)).toBeNull()
    expect(normalizePhone(undefined)).toBeNull()
  })

  it('uses another default country for local numbers', () => {
    expect(normalizePhone('07911 123456', 'GB')).toBe('447911123456')
    expect(normalizePhone('082 123 4567', 'ZA')).toBe('27821234567')
  })

  it('is idempotent on canonical values', () => {
    for (const p of ['27821234567', '447700900123', '14155552671']) {
      expect(normalizePhone(normalizePhone(p, 'ZA'), 'ZA')).toBe(p)
    }
  })
})

describe('getDefaultPhoneCountry', () => {
  const saved = process.env.NEXT_PUBLIC_DEFAULT_PHONE_COUNTRY
  afterEach(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_DEFAULT_PHONE_COUNTRY
    else process.env.NEXT_PUBLIC_DEFAULT_PHONE_COUNTRY = saved
  })

  it('defaults to ZA', () => {
    delete process.env.NEXT_PUBLIC_DEFAULT_PHONE_COUNTRY
    expect(getDefaultPhoneCountry()).toBe('ZA')
  })

  it('reads NEXT_PUBLIC_DEFAULT_PHONE_COUNTRY and ignores unknown codes', () => {
    process.env.NEXT_PUBLIC_DEFAULT_PHONE_COUNTRY = 'gb'
    expect(getDefaultPhoneCountry()).toBe('GB')
    expect(normalizePhone('07911 123456')).toBe('447911123456')
    process.env.NEXT_PUBLIC_DEFAULT_PHONE_COUNTRY = 'XX'
    expect(getDefaultPhoneCountry()).toBe('ZA')
  })
})

describe('formatPhoneForDisplay', () => {
  it('formats canonical numbers for people', () => {
    expect(formatPhoneForDisplay('27821234567')).toBe('+27 82 123 4567')
    expect(formatPhoneForDisplay('447700900123')).toBe('+44 7700 900123')
  })

  it('passes through what it cannot format', () => {
    expect(formatPhoneForDisplay('call me')).toBe('call me')
    expect(formatPhoneForDisplay('')).toBe('')
    expect(formatPhoneForDisplay(null)).toBe('')
  })
})

describe('phoneSearchDigits', () => {
  it('turns a typed query into digits that match canonical storage', () => {
    expect(phoneSearchDigits('082 123')).toBe('82123')
    expect(phoneSearchDigits('+27 82')).toBe('2782')
    expect(phoneSearchDigits('0027 82')).toBe('2782')
    expect(phoneSearchDigits('John')).toBeNull()
  })
})
