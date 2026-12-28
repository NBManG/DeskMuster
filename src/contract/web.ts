/** The displayed address must match the URL passed to the OS. */
export function webAddress(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\/[^/\\]/i.test(value) || /[\s\\\u202a-\u202e\u2066-\u2069]/u.test(value)) return null;
  try {
    const u = new URL(value);
    return u.username || u.password || !u.hostname || u.href.length > 2048 ? null : u.href;
  } catch { return null; }
}
