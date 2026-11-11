import { beforeEach, describe, expect, test } from 'bun:test'

import { db } from '../app/lib/db.ts'
import { insertPlays } from '../app/lib/plays.ts'
import { resolveRange } from '../app/lib/range.ts'
import { getHeatmap, getTimeline, getTopAlbums, getTopArtists, getTopPlaylists, getTopTracks, getTotals } from '../app/lib/stats.ts'

const USER = 'tester'
const today = Temporal.PlainDate.from('2026-10-29')
const at = (date: string, time = '12:00') =>
  Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(Temporal.Now.timeZoneId()).epochMilliseconds

function play(date: string, track: string, artist: string, overrides: Record<string, unknown> = {}) {
  return {
    playedAt: at(date),
    trackUri: `spotify:track:${track}`,
    trackName: track,
    artistName: artist,
    albumName: `${artist} LP`,
    msPlayed: 180_000,
    ...overrides,
  }
}

beforeEach(() => {
  db.run('DELETE FROM plays')
  db.run('DELETE FROM users')
  db.query('INSERT INTO users (id) VALUES (?)').run(USER)
})

describe('range', () => {
  test('presets resolve to inclusive local dates', () => {
    let range = resolveRange(new URLSearchParams('range=4w'), { first: null, last: null }, { today })
    expect(range.fromDate).toBe('2026-10-02')
    expect(range.toDate).toBe('2026-10-29')
    expect(range.bucket).toBe('day')
  })

  test('custom ranges swap reversed dates and pick a bucket', () => {
    let range = resolveRange(new URLSearchParams('range=custom&from=2026-06-01&to=2025-01-01'), { first: null, last: null }, { today })
    expect(range.fromDate).toBe('2025-01-01')
    expect(range.toDate).toBe('2026-06-01')
    expect(range.bucket).toBe('month')
  })
})

describe('stats', () => {
  test('aggregates top items, totals, and timeline within the range', () => {
    insertPlays(USER, 'history', [
      play('2026-10-20', 'a', 'Artist 1'),
      play('2026-10-21', 'a', 'Artist 1', { playedAt: at('2026-10-21', '08:00') }),
      play('2026-10-21', 'b', 'Artist 2', { msPlayed: 5_000 }), // under 30s: not a play, but counts as time
      play('2026-01-01', 'c', 'Artist 3'), // outside range
    ])

    let range = resolveRange(new URLSearchParams('range=4w'), { first: null, last: null }, { today })
    let totals = getTotals(USER, range)
    expect(totals.plays).toBe(2)
    expect(totals.ms).toBe(365_000)
    expect(totals.artists).toBe(2)

    let tracks = getTopTracks(USER, range)
    expect(tracks.map((t) => [t.name, t.plays])).toEqual([['a', 2]])
    expect(getTopArtists(USER, range)[0]!.name).toBe('Artist 1')
    expect(getTopAlbums(USER, range)[0]!.name).toBe('Artist 1 LP')

    let timeline = getTimeline(USER, range)
    expect(timeline).toHaveLength(28)
    expect(timeline.find((p) => p.key === '2026-10-21')!.plays).toBe(1)

    let heatmap = getHeatmap(USER, range)
    // 2026-10-21 is a Wednesday (index 2 when Monday-first)
    expect(heatmap[2]![8]).toBe(180_000)
  })

  test('dedupes the same stream seen by both the export and the sync', () => {
    insertPlays(USER, 'history', [play('2026-10-20', 'a', 'Artist 1')])
    let inserted = insertPlays(USER, 'sync', [
      play('2026-10-20', 'a', 'Artist 1', { playedAt: at('2026-10-20') + 4_000, contextType: 'playlist', contextUri: 'spotify:playlist:x' }),
      play('2026-10-20', 'a', 'Artist 1', { playedAt: at('2026-10-20', '15:00'), contextType: 'playlist', contextUri: 'spotify:playlist:x' }),
    ])
    expect(inserted).toBe(1)

    let range = resolveRange(new URLSearchParams('range=4w'), { first: null, last: null }, { today })
    expect(getTopPlaylists(USER, range)).toMatchObject([{ key: 'spotify:playlist:x', plays: 1, name: 'Unavailable playlist' }])
  })

  test('the basic and extended exports describe the same plays only once', () => {
    let extended = play('2026-10-20', 'a', 'Artist 1', { playedAt: at('2026-10-20', '12:00') + 37_000 })
    let basic = { ...play('2026-10-20', 'a', 'Artist 1'), trackUri: null } // minute-rounded, no URI
    expect(insertPlays(USER, 'history', [extended])).toBe(1)
    expect(insertPlays(USER, 'history', [basic])).toBe(0)
  })

  test('a single synced play absorbs only one of two close history plays', () => {
    insertPlays(USER, 'sync', [play('2026-10-20', 'a', 'Artist 1')])
    let inserted = insertPlays(USER, 'history', [
      play('2026-10-20', 'a', 'Artist 1', { playedAt: at('2026-10-20') - 50_000 }),
      play('2026-10-20', 'a', 'Artist 1', { playedAt: at('2026-10-20') + 45_000 }),
    ])
    expect(inserted).toBe(1)
    // Re-importing the same export is still idempotent.
    expect(
      insertPlays(USER, 'history', [
        play('2026-10-20', 'a', 'Artist 1', { playedAt: at('2026-10-20') - 50_000 }),
        play('2026-10-20', 'a', 'Artist 1', { playedAt: at('2026-10-20') + 45_000 }),
      ]),
    ).toBe(0)
  })
})
