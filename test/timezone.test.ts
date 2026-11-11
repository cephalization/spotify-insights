import { beforeEach, expect, test } from 'bun:test'

import { db } from '../app/lib/db.ts'
import { insertPlays } from '../app/lib/plays.ts'
import { resolveRange } from '../app/lib/range.ts'
import { setUserTimeZone, timeZoneFromCookie, userTimeZone, validTimeZone } from '../app/lib/timezone.ts'
import { getUser } from '../app/lib/users.ts'

const USER = 'traveler'

beforeEach(() => {
  for (let table of ['plays', 'users']) db.run(`DELETE FROM ${table}`)
  db.query('INSERT INTO users (id) VALUES (?)').run(USER)
})

function expected(ms: number, zone: string) {
  let local = Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone)
  return { day: local.toPlainDate().toString(), hour: local.hour, weekday: local.dayOfWeek - 1 }
}

const stored = () =>
  db
    .query<{ playedAt: number; day: string; hour: number; weekday: number }, [string]>(
      'SELECT played_at AS playedAt, local_day AS day, local_hour AS hour, local_weekday AS weekday FROM plays WHERE user_id = ? ORDER BY played_at',
    )
    .all(USER)

test('new plays are filed in the user zone', () => {
  setUserTimeZone(USER, 'Asia/Tokyo')
  let at = Date.UTC(2025, 2, 1, 20, 30) // Sat 20:30 UTC = Sun 05:30 in Tokyo
  insertPlays(USER, 'history', [{ playedAt: at, trackUri: null, trackName: 'x', artistName: 'y', albumName: null, msPlayed: 1 }])
  expect(stored()[0]).toMatchObject({ day: '2025-03-02', hour: 5, weekday: 6 })
  expect(getUser(USER)!.timeZone).toBe('Asia/Tokyo')
})

test('changing zone re-files every play exactly as Temporal would, across DST changes', () => {
  // Every ~7h for three years: hits both sides of each DST switch, plus the switch hours themselves.
  let start = Date.UTC(2022, 0, 1)
  let plays = Array.from({ length: 3 * 365 * 3.4 }, (_, i) => ({
    playedAt: start + i * 7 * 3_600_000 + (i % 60) * 60_000,
    trackUri: null,
    trackName: `t${i}`,
    artistName: 'a',
    albumName: null,
    msPlayed: 1,
  }))
  plays.push(
    // 2024-03-10 06:59 / 07:00 UTC: the US spring-forward instant (01:59 EST → 03:00 EDT).
    ...[Date.UTC(2024, 2, 10, 6, 59), Date.UTC(2024, 2, 10, 7, 0)].map((playedAt, i) => ({ ...plays[0]!, playedAt, trackName: `dst${i}` })),
  )
  insertPlays(USER, 'history', plays)

  for (let zone of ['America/New_York', 'Europe/London', 'Australia/Lord_Howe', 'Asia/Kolkata', 'UTC']) {
    expect(setUserTimeZone(USER, zone)).toBe(true)
    expect(userTimeZone(USER)).toBe(zone)
    for (let row of stored()) {
      let want = expected(row.playedAt, zone)
      if (row.day !== want.day || row.hour !== want.hour || row.weekday !== want.weekday) {
        throw new Error(`${zone} ${new Date(row.playedAt).toISOString()}: got ${JSON.stringify(row)} want ${JSON.stringify(want)}`)
      }
    }
  }
  expect(setUserTimeZone(USER, 'UTC')).toBe(false) // unchanged
  expect(setUserTimeZone(USER, 'Mars/Olympus')).toBe(false)
})

test('cookie parsing and range math use the zone', () => {
  let request = new Request('http://x/', { headers: { cookie: 'a=1; tz=America%2FChicago; b=2' } })
  expect(timeZoneFromCookie(request)).toBe('America/Chicago')
  expect(timeZoneFromCookie(new Request('http://x/', { headers: { cookie: 'tz=nope' } }))).toBeNull()
  expect(validTimeZone('utc')).toBe('UTC')

  let today = Temporal.PlainDate.from('2026-07-15')
  let ny = resolveRange(new URLSearchParams('range=4w'), { first: null, last: null }, { today, timeZone: 'America/New_York' })
  let tokyo = resolveRange(new URLSearchParams('range=4w'), { first: null, last: null }, { today, timeZone: 'Asia/Tokyo' })
  expect(ny.from - tokyo.from).toBe(13 * 3_600_000)
})
