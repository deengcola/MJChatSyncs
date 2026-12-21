import { describe, expect, it } from 'vitest'
import { encrypt, decrypt } from './encryption'
import { MASKED_TOKEN } from './masked-token'
import { resolveAccessToken, resolveVerifyToken, TokenInputError } from './config-secrets'

describe('resolveAccessToken', () => {
  it('encrypts a newly entered token', () => {
    const r = resolveAccessToken('  new-token  ', encrypt('old'))
    expect(r.plain).toBe('new-token')
    expect(decrypt(r.encrypted)).toBe('new-token')
  })

  it('keeps the stored ciphertext untouched when editing without a new token', () => {
    const stored = encrypt('stored-token')
    for (const incoming of [undefined, null, '', '   ', MASKED_TOKEN]) {
      const r = resolveAccessToken(incoming, stored)
      expect(r.encrypted).toBe(stored)
      expect(r.plain).toBe('stored-token')
    }
  })

  it('requires a token for a new connection', () => {
    expect(() => resolveAccessToken('', null)).toThrow(TokenInputError)
  })

  it('asks for the token again when the stored one cannot be decrypted', () => {
    expect(() => resolveAccessToken(undefined, 'garbage')).toThrow(TokenInputError)
  })
})

describe('resolveVerifyToken', () => {
  it('keeps the stored token when the field is blank (never wipes it)', () => {
    const stored = encrypt('verify-me')
    expect(resolveVerifyToken('', stored)).toBe(stored)
    expect(resolveVerifyToken(undefined, stored)).toBe(stored)
    expect(resolveVerifyToken(null, stored)).toBe(stored)
  })

  it('does not re-encrypt an unchanged token', () => {
    const stored = encrypt('verify-me')
    expect(resolveVerifyToken('verify-me', stored)).toBe(stored)
  })

  it('never double-encrypts a value that is already ciphertext', () => {
    const cipher = encrypt('verify-me')
    const out = resolveVerifyToken(cipher, null)
    expect(out).toBe(cipher)
    expect(decrypt(out!)).toBe('verify-me')
  })

  it('encrypts a changed token exactly once', () => {
    const out = resolveVerifyToken('brand-new', encrypt('old'))!
    expect(decrypt(out)).toBe('brand-new')
  })

  it('returns null for a new config with no verify token', () => {
    expect(resolveVerifyToken('', null)).toBeNull()
  })
})
