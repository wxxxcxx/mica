/** Message of a caught value, or the caller's fallback for non-Errors. */
export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}
