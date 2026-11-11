import { beforeEach, expect, test } from 'bun:test'

import { db } from '../app/lib/db.ts'
import { cursorForDate, getHistoryPage, resolveTimeZone } from '../app/lib/history.ts'
import { insertPlays } from '../app/lib/plays.ts'

const USER = 'historian'
const BASE = Date.UTC(2024, 0, 1, 12)

beforeEach(() => {
  for (let table of ['plays', 'users']) db.run(`DELETE FROM ${table}`)
  db.query('INSERT INTO users (id) VALUES (?)').run(USER)
  insertPlays(
    USER,
    'history',
    Array.from({ length: 250 }, (_, i) => ({
      playedAt: BASE + i * 3_600_000,
      trackUri: i % 2 ? `spotify:track:abc${i}` : null,
      trackName: `Song ${i}`,
      artistName: 'Artist',
      albumName: 'Album',
      msPlayed: 185_000,
    })),
  )
})

test('pages through every play newest first without gaps or repeats', () => {
  let seen: string[] = []
  let cursor: string | null = null
  let pages = 0
  do {
    let page = getHistoryPage(USER, cursor, 'UTC', 100)
    seen.push(...page.rows.map((row) => row.trackName))
    cursor = page.next
    pages++
  } while (cursor)
  expect(pages).toBe(3)
  expect(seen).toHaveLength(250)
  expect(new Set(seen).size).toBe(250)
  expect(seen[0]).toBe('Song 249')
  expect(seen.at(-1)).toBe('Song 0')
})

test('rows link titles to Spotify and artists to their page', () => {
  let [withUri, withoutUri] = getHistoryPage(USER, null, 'UTC', 2).rows
  expect(withUri!.trackHref).toBe('https://open.spotify.com/track/abc249')
  expect(withoutUri!.trackHref).toStartWith('https://open.spotify.com/search/')
  expect(withUri!.artistHref).toBe('/artists/Artist')
  expect(withUri!.played).toBe('3:05')
})

test('jumping to a date starts at the end of that day', () => {
  let date = Temporal.Instant.fromEpochMilliseconds(BASE + 100 * 3_600_000).toZonedDateTimeISO('UTC').toPlainDate()
  let page = getHistoryPage(USER, cursorForDate(date.toString(), 'UTC'), 'UTC', 5)
  expect(page.rows[0]!.day).toBe(date.toString())
  expect(page.rows[0]!.day).not.toBe(date.add({ days: 1 }).toString())
  expect(cursorForDate('not-a-date')).toBeNull()
})

test('days and times follow the viewer time zone', () => {
  // 2024-01-05 02:00 UTC is still Jan 4, 9pm in New York.
  let late = Date.UTC(2024, 0, 5, 2)
  db.run('DELETE FROM plays')
  insertPlays(USER, 'history', [{ playedAt: late, trackUri: null, trackName: 'Late', artistName: 'A', albumName: null, msPlayed: 1000 }])
  let [utc] = getHistoryPage(USER, null, 'UTC').rows
  let [ny] = getHistoryPage(USER, null, 'America/New_York').rows
  expect([utc!.day, utc!.time]).toEqual(['2024-01-05', '2:00 AM'])
  expect([ny!.day, ny!.time]).toEqual(['2024-01-04', '9:00 PM'])
  expect(ny!.dayLabel).toBe('Thursday, January 4, 2024')

  // Jumping to Jan 4 in New York includes the 9pm play; in UTC it falls on the next day.
  expect(getHistoryPage(USER, cursorForDate('2024-01-04', 'America/New_York'), 'America/New_York').rows).toHaveLength(1)
  expect(getHistoryPage(USER, cursorForDate('2024-01-04', 'UTC'), 'UTC').rows).toHaveLength(0)
  expect(resolveTimeZone('Not/AZone')).toBe(Temporal.Now.timeZoneId())
  expect(resolveTimeZone('Europe/Berlin')).toBe('Europe/Berlin')
})
