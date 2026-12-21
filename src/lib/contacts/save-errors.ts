/** User-facing message for a failed contact insert/update. */
export function contactSaveErrorMessage(err: unknown, fallback: string): string {
  const e = err as { code?: string; message?: string } | null
  if (e?.code === '23505') return 'Another contact already has this phone number.'
  if (err instanceof Error && err.message) return err.message
  return e?.message || fallback
}
