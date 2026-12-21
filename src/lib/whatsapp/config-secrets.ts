import { encrypt, decrypt } from './encryption'
import { MASKED_TOKEN } from './masked-token'

/** A problem with what the user submitted (HTTP 400), not a server fault. */
export class TokenInputError extends Error {}

function clean(value: unknown): string {
  if (typeof value !== 'string') return ''
  const v = value.trim()
  return v === MASKED_TOKEN ? '' : v
}

/** True when `value` is already ciphertext produced with our ENCRYPTION_KEY. */
export function isOwnCiphertext(value: string): boolean {
  try {
    decrypt(value)
    return true
  } catch {
    return false
  }
}

/**
 * Access token to store, plus the plaintext to verify with Meta.
 * A new token wins; otherwise an edit keeps the stored ciphertext as is.
 * Throws TokenInputError when neither is usable.
 */
export function resolveAccessToken(
  incoming: unknown,
  existingEncrypted: string | null | undefined,
): { encrypted: string; plain: string } {
  const v = clean(incoming)
  if (v) return { encrypted: encrypt(v), plain: v }
  if (!existingEncrypted) {
    throw new TokenInputError('access_token is required for a new connection')
  }
  try {
    return { encrypted: existingEncrypted, plain: decrypt(existingEncrypted) }
  } catch {
    throw new TokenInputError(
      'The stored access token could not be decrypted (was ENCRYPTION_KEY changed?). Enter the access token again.',
    )
  }
}

/**
 * Verify token to store. Never wipes an existing token when the field comes
 * back empty, never re-encrypts an unchanged one, and never double-encrypts a
 * value that is already our ciphertext.
 */
export function resolveVerifyToken(
  incoming: unknown,
  existingEncrypted: string | null | undefined,
): string | null {
  const v = clean(incoming)
  if (!v) return existingEncrypted ?? null
  if (existingEncrypted) {
    try {
      if (decrypt(existingEncrypted) === v) return existingEncrypted
    } catch {
      // Unreadable stored value: replace it with the new one below.
    }
  }
  if (isOwnCiphertext(v)) return v
  return encrypt(v)
}
