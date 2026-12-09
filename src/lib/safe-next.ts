/**
 * A post-login destination, accepted only as a same-site relative path.
 * Rejects absolute URLs, protocol-relative "//host" and "/\host" forms, and
 * control characters, so a crafted ?next= cannot send a user off-site.
 */
export function safeNext(raw: string | null | undefined, fallback = '/portfolio'): string {
  if (!raw || typeof raw !== 'string') return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(raw) || raw.length > 512) return fallback;
  return raw;
}
