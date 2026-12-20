import { ValidationError } from '../errors.js'

function urlRejected(message: string): ValidationError {
  return new ValidationError(message, { code: 'OTS_CLIENT_CALENDAR_URL_REJECTED' })
}

/**
 * Browser URL guard: DNS/IP resolution is impossible and meaningless in a browser
 * (CORS is the trust boundary), so this validates only URL structure. Callers must
 * still restrict to a fixed calendar allowlist.
 */
// eslint-disable-next-line @typescript-eslint/require-await -- async so a bad URL rejects instead of throwing
export async function assertSafeCalendarUrlStructural(url: string): Promise<void> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw urlRejected(`Calendar URL is not valid: "${url}"`)
  }
  if (parsed.protocol !== 'https:') {
    throw urlRejected(`Calendar URL must use https: "${url}"`)
  }
  if (parsed.username || parsed.password) {
    throw urlRejected(`Calendar URL must not contain embedded credentials: "${url}"`)
  }
}
