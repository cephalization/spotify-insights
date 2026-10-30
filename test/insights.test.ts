import { beforeEach, describe, expect, test } from 'bun:test'

import { getArtistProfile } from '../app/lib/artist.ts'
import { db } from '../app/lib/db.ts'
import { insertPlays, type NewPlay } from '../app/lib/plays.ts'
import { getForgottenFavorites, getOnThisDay } from '../app/lib/rediscover.ts'
import { getRewind, getYears, longestStreak } from '../app/lib/rewind.ts'

const USER = 'insights'
const zone = () => Temporal.Now.timeZoneId()
const at = (date: string, time = '12:00') => Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(zone()).epochMilliseconds

function play(date: string, track: string, artist: string, extra: Partial<NewPlay> = {}): NewPlay {
  return { playedAt: at(date), trackUri: `spotify:track:${track}`, trackName: track, artistName: artist, albumName: `${artist} LP`, msPlayed: 200_000, ...extra }
}

beforeEach(() => {
  for (let table of ['plays', 'tracks', 'artists', 'users']) db.run(`DELETE FROM ${table}`)
  db.query('INSERT INTO users (id) VALUES (?)').run(USER)
})

test('longest streak counts consecutive calendar days across month boundaries', () => {
  expect(longestStreak([])).toBeNull()
  expect(longestStreak(['2024-01-30', '2024-01-31', '2024-02-01', '2024-02-03', '2024-02-04'])).toEqual({
    days: 3,
    start: '2024-01-30',
    end: '2024-02-01',
  })
})

describe('rewind', () => {
  beforeEach(() => {
    insertPlays(USER, 'history', [
      play('2023-06-01', 'old', 'Veteran'),
      play('2023-06-02', 'old', 'Veteran'),
      // 2024: Veteran continues, Newcomer is discovered, one song goes on repeat on Mar 3.
      play('2024-01-10', 'old', 'Veteran'),
      play('2024-03-02', 'fresh', 'Newcomer'),
      ...Array.from({ length: 5 }, (_, i) => play('2024-03-03', 'fresh', 'Newcomer', { playedAt: at('2024-03-03', `0${i + 1}:00`) })),
      play('2024-03-04', 'other', 'Veteran'),
      ...Array.from({ length: 10 }, (_, i) =>
        play('2024-05-01', 'skippy', 'Veteran', { playedAt: at('2024-05-01', `1${i}:00`), skipped: i < 6, msPlayed: i < 6 ? 20_000 : 200_000 }),
      ),
    ])
  })

  test('lists years with listening totals', () => {
    expect(getYears(USER).map((year) => year.year)).toEqual([2023, 2024])
  })

  test('computes the year in review', () => {
    let rewind = getRewind(USER, 2024)!
    expect(rewind.isFirstYear).toBe(false)
    expect(rewind.previousYearMs).toBe(400_000)
    expect(rewind.topTracks[0]!.name).toBe('fresh')
    expect(rewind.discoveries).toMatchObject({ count: 1, top: [{ name: 'Newcomer', firstDay: '2024-03-02', plays: 6 }] })
    expect(rewind.onRepeat).toMatchObject({ day: '2024-03-03', track: 'fresh', plays: 5 })
    expect(rewind.biggestDay?.day).toBe('2024-03-03')
    expect(rewind.longestStreak).toMatchObject({ days: 3, start: '2024-03-02', end: '2024-03-04' })
    expect(rewind.mostSkipped).toMatchObject({ track: 'skippy', skipRate: 0.6 })
    expect(rewind.months).toHaveLength(12)
    expect(rewind.months[2]).toMatchObject({ month: '2024-03', topArtist: 'Newcomer' })
  })

  test('returns null for a year with no listening', () => {
    expect(getRewind(USER, 2019)).toBeNull()
  })
})

describe('rediscover', () => {
  test('finds heavily played tracks that went quiet, with their peak year', () => {
    let now = at('2026-10-29')
    insertPlays(USER, 'history', [
      ...Array.from({ length: 9 }, (_, i) => play(`2023-0${(i % 9) + 1}-15`, 'faded', 'Old Flame')),
      ...Array.from({ length: 9 }, (_, i) => play(`2026-0${(i % 9) + 1}-15`, 'current', 'Still Here')),
      ...Array.from({ length: 3 }, (_, i) => play(`2022-0${i + 1}-15`, 'rare', 'Barely Knew')),
    ])
    let forgotten = getForgottenFavorites(USER, { now })
    expect(forgotten.map((track) => [track.name, track.plays, track.peakYear])).toEqual([['faded', 9, '2023']])
  })

  test('on this day groups earlier years, newest first', () => {
    insertPlays(USER, 'history', [
      play('2024-10-29', 'a', 'X'),
      play('2024-10-29', 'a', 'X', { playedAt: at('2024-10-29', '18:00') }),
      play('2022-10-29', 'b', 'Y'),
      play('2022-10-30', 'c', 'Z'),
      play('2026-10-29', 'today', 'Now'),
    ])
    let days = getOnThisDay(USER, Temporal.PlainDate.from('2026-10-29'))
    expect(days.map((day) => [day.year, day.tracks.map((track) => [track.name, track.plays])])).toEqual([
      ['2024', [['a', 2]]],
      ['2022', [['b', 1]]],
    ])
  })
})

test('artist profile ranks the artist and fills gaps in the monthly series', () => {
  insertPlays(USER, 'history', [
    play('2024-01-05', 'first', 'Lifer'),
    play('2024-04-05', 'second', 'Lifer'),
    play('2024-04-06', 'second', 'Lifer'),
    play('2024-02-01', 'x', 'Bigger', { msPlayed: 3_000_000 }),
  ])
  let artist = getArtistProfile(USER, 'Lifer')!
  expect(artist).toMatchObject({ rank: 2, plays: 3, tracks: 2, firstTrack: 'first' })
  expect(artist.months.map((month) => month.key)).toEqual(['2024-01', '2024-02', '2024-03', '2024-04'])
  expect(artist.topTracks[0]!.name).toBe('second')
  expect(getArtistProfile(USER, 'Nobody')).toBeNull()
})
