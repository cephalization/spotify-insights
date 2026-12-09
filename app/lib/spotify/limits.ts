import { db } from '../db.ts'

// Spotify's Dev Mode quota is per app, not per user, and once an endpoint is over it, every further
// call is refused until the quota resets (about once a day). Instead of knocking on that door every
// sync, remember the pause in the database (so a restart doesn't forget it) and skip the endpoint
// until then. Pauses are per endpoint family because the cap has been seen on catalog lookups
// (/tracks) while recently-played kept working.

export interface Pause {
  bucket: string
  until: number
  reason: string
}

const KEY = 'spotify_pause:'
/** No Retry-After on a quota error: try again after the next UTC midnight (one probe a day). */
const FALLBACK_RESET_UTC_HOUR = 1

/**
 * "/v1/tracks/abc" → "tracks", "/v1/me/player/recently-played" → "me/player". The now-playing poll and
 * player commands get their own buckets so a rate limit there can never pause the recently-played sync.
 */
export function bucketFor(url: string) {
  let parts = new URL(url).pathname.replace(/^\/v1\//, '').split('/')
  if (parts[0] === 'me' && parts[1] === 'player') {
    if (parts[2] === 'recently-played') return 'me/player'
    // The badge's poll (GET /me/player or /currently-playing) and player commands each get a bucket.
    if (!parts[2] || parts[2] === 'currently-playing') return 'me/player/currently-playing'
    return 'me/player/control'
  }
  return parts[0] === 'me' && parts[1] ? `me/${parts[1]}` : (parts[0] ?? '')
}

export function activePause(bucket: string, now = Date.now()): Pause | null {
  let row = db.query<{ value: string }, [string]>('SELECT value FROM app_state WHERE key = ?').get(KEY + bucket)
  if (!row) return null
  let pause = JSON.parse(row.value) as Pause
  if (pause.until > now) return pause
  db.query('DELETE FROM app_state WHERE key = ?').run(KEY + bucket)
  console.log(`[spotify] ${bucket} pause over; resuming requests`)
  return null
}

export function listPauses(now = Date.now()): Pause[] {
  return db
    .query<{ value: string }, [string]>('SELECT value FROM app_state WHERE key LIKE ?')
    .all(`${KEY}%`)
    .map((row) => JSON.parse(row.value) as Pause)
    .filter((pause) => pause.until > now)
}

export function nextFallbackReset(now = Date.now()) {
  let reset = new Date(now)
  reset.setUTCHours(FALLBACK_RESET_UTC_HOUR, 0, 0, 0)
  if (reset.getTime() <= now) reset.setUTCDate(reset.getUTCDate() + 1)
  return reset.getTime()
}

export function pauseBucket(bucket: string, retryAfterSeconds: number | null, reason: string, now = Date.now()): Pause {
  let until = retryAfterSeconds ? now + retryAfterSeconds * 1000 : nextFallbackReset(now)
  let pause = { bucket, until, reason }
  db.query('INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(
    KEY + bucket,
    JSON.stringify(pause),
  )
  console.warn(
    `[spotify] 429 ${reason} on /${bucket} (Retry-After: ${retryAfterSeconds ?? 'none'}); pausing /${bucket} until ${new Date(until).toISOString()}`,
  )
  return pause
}
