import { bumpDataVersion } from './cache.ts'
import { db } from './db.ts'

// Every user sees days, hours and "today" in their own time zone. The browser reports its zone in a
// cookie (set on every page by the entry script); the first request that carries a new zone saves it
// and re-files that user's plays. Stored local_day / local_hour / local_weekday stay in sync with it,
// so the SQL that groups by day or hour never needs time zone math.

export const TIME_ZONE_COOKIE = 'tz'

export function serverTimeZone() {
  return Temporal.Now.timeZoneId()
}

/** A canonical IANA zone id, or null if the value isn't one. */
export function validTimeZone(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    return Temporal.Now.zonedDateTimeISO(value).timeZoneId
  } catch {
    return null
  }
}

export function userTimeZone(userId: string): string {
  let row = db.query<{ zone: string | null }, [string]>('SELECT time_zone AS zone FROM users WHERE id = ?').get(userId)
  return row?.zone ?? serverTimeZone()
}

export function timeZoneFromCookie(request: Request): string | null {
  let raw = request.headers
    .get('cookie')
    ?.split(/;\s*/)
    .find((part) => part.startsWith(`${TIME_ZONE_COOKIE}=`))
    ?.slice(TIME_ZONE_COOKIE.length + 1)
  if (!raw) return null
  try {
    return validTimeZone(decodeURIComponent(raw))
  } catch {
    return null
  }
}

/** Saves the user's zone and, if it changed, recomputes the local fields of all their plays. */
export function setUserTimeZone(userId: string, timeZone: string): boolean {
  let zone = validTimeZone(timeZone)
  if (!zone) return false
  let current = db.query<{ zone: string | null }, [string]>('SELECT time_zone AS zone FROM users WHERE id = ?').get(userId)
  if (!current || current.zone === zone) return false
  let started = performance.now()
  db.transaction(() => {
    db.query('UPDATE users SET time_zone = ? WHERE id = ?').run(zone, userId)
    relocalizePlays(userId, zone)
  })()
  bumpDataVersion()
  console.log(`[tz] ${userId}: ${current.zone ?? 'server default'} → ${zone} (${Math.round(performance.now() - started)}ms)`)
  return true
}

/**
 * Recomputes local_day/hour/weekday for a user's plays in `timeZone`. Instead of touching rows one by
 * one, it walks the zone's UTC-offset periods (one per DST change) and updates each period's plays
 * in a single statement with that fixed offset: about two statements per year of history.
 */
export function relocalizePlays(userId: string, timeZone: string) {
  let bounds = db
    .query<{ first: number | null; last: number | null }, [string]>(
      'SELECT min(played_at) AS first, max(played_at) AS last FROM plays WHERE user_id = ?',
    )
    .get(userId)!
  if (bounds.first === null || bounds.last === null) return

  let update = db.query(
    `UPDATE plays SET
       local_day = date((played_at + ?1) / 1000, 'unixepoch'),
       local_hour = CAST(strftime('%H', (played_at + ?1) / 1000, 'unixepoch') AS INTEGER),
       local_weekday = (CAST(strftime('%w', (played_at + ?1) / 1000, 'unixepoch') AS INTEGER) + 6) % 7
     WHERE user_id = ?2 AND played_at >= ?3 AND played_at < ?4`,
  )
  let end = bounds.last + 1
  let start = bounds.first
  while (start < end) {
    let local = Temporal.Instant.fromEpochMilliseconds(start).toZonedDateTimeISO(timeZone)
    let transition = local.getTimeZoneTransition('next')
    let periodEnd = Math.min(transition?.epochMilliseconds ?? end, end)
    update.run(local.offsetNanoseconds / 1_000_000, userId, start, periodEnd)
    start = periodEnd
  }
}
