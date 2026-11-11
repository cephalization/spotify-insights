import { memo } from './cache.ts'
import { db } from './db.ts'
import { resolveRange, type DateRange } from './range.ts'
import { userTimeZone } from './timezone.ts'
import { getTopAlbums, getTopArtists, getTopTracks, getTotals, MIN_STREAM_MS, type TopItem, type Totals } from './stats.ts'

// A Wrapped-style year in review for any year in your history, computed from the local play log.

export interface YearSummary {
  year: number
  ms: number
  plays: number
}

export interface Rewind {
  year: number
  range: DateRange
  isFirstYear: boolean
  totals: Totals
  previousYearMs: number | null
  topTracks: TopItem[]
  topArtists: TopItem[]
  topAlbums: TopItem[]
  discoveries: { count: number; top: { name: string; plays: number; ms: number; firstDay: string; imageUrl: string | null }[] }
  biggestDay: { day: string; ms: number; plays: number; topTrack: string | null; topTrackUri: string | null; topArtist: string | null } | null
  onRepeat: { day: string; track: string; artist: string; uri: string | null; plays: number } | null
  longestStreak: { days: number; start: string; end: string } | null
  months: { month: string; ms: number; topArtist: string | null }[]
  peakHour: number | null
  mostSkipped: { track: string; artist: string; uri: string | null; skipRate: number; plays: number } | null
  badges: { title: string; detail: string }[]
}

export function getYears(userId: string): YearSummary[] {
  return memo(`years:${userId}`, () =>
    db
      .query<YearSummary, [string]>(
        `SELECT CAST(substr(local_day, 1, 4) AS INTEGER) AS year, sum(ms_played) AS ms,
                count(*) FILTER (WHERE ms_played >= ${MIN_STREAM_MS}) AS plays
         FROM plays WHERE user_id = ? GROUP BY year ORDER BY year`,
      )
      .all(userId),
  )
}

function yearRange(year: number, timeZone: string) {
  return resolveRange(
    new URLSearchParams({ range: 'custom', from: `${year}-01-01`, to: `${year}-12-31` }),
    { first: null, last: null },
    { timeZone },
  )
}

export function getRewind(userId: string, year: number): Rewind | null {
  return memo(`rewind:${userId}:${year}`, () => computeRewind(userId, year))
}

function computeRewind(userId: string, year: number): Rewind | null {
  let years = getYears(userId)
  let summary = years.find((entry) => entry.year === year)
  if (!summary) return null

  let range = yearRange(year, userTimeZone(userId))
  let params = { user: userId, from: range.from, to: range.to }
  const WHERE = 'p.user_id = $user AND p.played_at >= $from AND p.played_at < $to'

  let totals = getTotals(userId, range)

  // Artists whose first-ever play falls in this year.
  let discoveryRows = db
    .query<{ name: string; plays: number; ms: number; firstDay: string; imageUrl: string | null; total: number }, typeof params>(
      `WITH firsts AS (
         SELECT artist_name, min(played_at) AS first_at FROM plays WHERE user_id = $user GROUP BY artist_name
       )
       SELECT p.artist_name AS name,
              count(*) FILTER (WHERE p.ms_played >= ${MIN_STREAM_MS}) AS plays,
              sum(p.ms_played) AS ms,
              min(p.local_day) AS firstDay,
              coalesce(max(a.image_url), max(t.image_url)) AS imageUrl,
              count(*) OVER () AS total
       FROM plays p
         JOIN firsts f ON f.artist_name = p.artist_name
         LEFT JOIN tracks t ON t.uri = p.track_uri
         LEFT JOIN artists a ON a.uri = t.artist_uri AND a.name = p.artist_name
       WHERE ${WHERE} AND f.first_at >= $from AND f.first_at < $to
       GROUP BY p.artist_name
       ORDER BY plays DESC LIMIT 6`,
    )
    .all(params)

  let biggestDay = db
    .query<{ day: string; ms: number; plays: number }, typeof params>(
      `SELECT local_day AS day, sum(ms_played) AS ms, count(*) FILTER (WHERE ms_played >= ${MIN_STREAM_MS}) AS plays
       FROM plays p WHERE ${WHERE} GROUP BY local_day ORDER BY ms DESC LIMIT 1`,
    )
    .get(params)

  let biggestDayTop = biggestDay
    ? db
        .query<{ track: string; artist: string; uri: string | null }, [string, string]>(
          `SELECT track_name AS track, artist_name AS artist, max(track_uri) AS uri FROM plays
           WHERE user_id = ? AND local_day = ? GROUP BY track_name, artist_name ORDER BY sum(ms_played) DESC LIMIT 1`,
        )
        .get(userId, biggestDay.day)
    : null

  let onRepeat = db
    .query<{ day: string; track: string; artist: string; uri: string | null; plays: number }, typeof params>(
      `SELECT local_day AS day, track_name AS track, artist_name AS artist, max(track_uri) AS uri, count(*) AS plays
       FROM plays p WHERE ${WHERE} AND ms_played >= ${MIN_STREAM_MS}
       GROUP BY local_day, track_name, artist_name ORDER BY plays DESC LIMIT 1`,
    )
    .get(params)

  let days = db
    .query<{ day: string }, typeof params>(`SELECT DISTINCT local_day AS day FROM plays p WHERE ${WHERE} ORDER BY day`)
    .all(params)
    .map((row) => row.day)

  let monthRows = db
    .query<{ month: string; artist: string; ms: number }, typeof params>(
      `SELECT substr(local_day, 1, 7) AS month, artist_name AS artist, sum(ms_played) AS ms
       FROM plays p WHERE ${WHERE} GROUP BY month, artist_name`,
    )
    .all(params)

  let hours = db
    .query<{ hour: number; weekday: number; ms: number }, typeof params>(
      `SELECT local_hour AS hour, local_weekday AS weekday, sum(ms_played) AS ms
       FROM plays p WHERE ${WHERE} GROUP BY hour, weekday`,
    )
    .all(params)

  let mostSkipped = db
    .query<{ track: string; artist: string; uri: string | null; skipRate: number; plays: number }, typeof params>(
      `SELECT track_name AS track, artist_name AS artist, max(track_uri) AS uri, avg(skipped) AS skipRate, count(*) AS plays
       FROM plays p WHERE ${WHERE} AND skipped IS NOT NULL
       GROUP BY track_name, artist_name HAVING plays >= 8
       ORDER BY skipRate DESC, plays DESC LIMIT 1`,
    )
    .get(params)

  let topArtists = getTopArtists(userId, range, 'time', 5)
  let previous = years.find((entry) => entry.year === year - 1)

  return {
    year,
    range,
    isFirstYear: years[0]?.year === year,
    totals,
    previousYearMs: previous?.ms ?? null,
    topTracks: getTopTracks(userId, range, 'plays', 5),
    topArtists,
    topAlbums: getTopAlbums(userId, range, 'plays', 5),
    discoveries: {
      count: discoveryRows[0]?.total ?? 0,
      top: discoveryRows.map(({ total: _total, ...row }) => row),
    },
    biggestDay: biggestDay
      ? { ...biggestDay, topTrack: biggestDayTop?.track ?? null, topTrackUri: biggestDayTop?.uri ?? null, topArtist: biggestDayTop?.artist ?? null }
      : null,
    onRepeat: onRepeat && onRepeat.plays >= 3 ? onRepeat : null,
    longestStreak: longestStreak(days),
    months: summarizeMonths(year, monthRows),
    peakHour: peakHour(hours),
    mostSkipped: mostSkipped && mostSkipped.skipRate >= 0.3 ? mostSkipped : null,
    badges: badges(hours, totals, topArtists),
  }
}

export function longestStreak(days: string[]): Rewind['longestStreak'] {
  if (days.length === 0) return null
  let best = { days: 1, start: days[0]!, end: days[0]! }
  let current = { ...best }
  for (let index = 1; index < days.length; index++) {
    let previous = Temporal.PlainDate.from(days[index - 1]!)
    let day = days[index]!
    if (Temporal.PlainDate.compare(previous.add({ days: 1 }), Temporal.PlainDate.from(day)) === 0) {
      current = { days: current.days + 1, start: current.start, end: day }
    } else {
      current = { days: 1, start: day, end: day }
    }
    if (current.days > best.days) best = current
  }
  return best
}

function summarizeMonths(year: number, rows: { month: string; artist: string; ms: number }[]) {
  return Array.from({ length: 12 }, (_, index) => {
    let month = `${year}-${String(index + 1).padStart(2, '0')}`
    let entries = rows.filter((row) => row.month === month)
    let top = entries.reduce<(typeof entries)[number] | null>((best, row) => (!best || row.ms > best.ms ? row : best), null)
    return { month, ms: entries.reduce((sum, row) => sum + row.ms, 0), topArtist: top?.artist ?? null }
  })
}

function peakHour(rows: { hour: number; ms: number }[]) {
  let byHour = Array<number>(24).fill(0)
  for (let row of rows) byHour[row.hour]! += row.ms
  let max = Math.max(...byHour)
  return max > 0 ? byHour.indexOf(max) : null
}

function badges(hours: { hour: number; weekday: number; ms: number }[], totals: Totals, topArtists: TopItem[]) {
  let total = hours.reduce((sum, row) => sum + row.ms, 0)
  if (total === 0) return []
  let share = (predicate: (row: { hour: number; weekday: number }) => boolean) =>
    hours.filter(predicate).reduce((sum, row) => sum + row.ms, 0) / total

  let result: { title: string; detail: string; score: number }[] = []
  let night = share((row) => row.hour >= 22 || row.hour < 4)
  let morning = share((row) => row.hour >= 5 && row.hour < 9)
  let weekend = share((row) => row.weekday >= 5)
  let topFiveShare = topArtists.reduce((sum, artist) => sum + artist.ms, 0) / totals.ms
  let variety = totals.plays ? totals.artists / totals.plays : 0

  if (night > 0.2) result.push({ title: 'Night owl', detail: `${Math.round(night * 100)}% of your listening happened after 10pm`, score: night })
  if (morning > 0.15) result.push({ title: 'Early riser', detail: `${Math.round(morning * 100)}% of your listening was before 9am`, score: morning })
  if (weekend > 0.38) result.push({ title: 'Weekend warrior', detail: `${Math.round(weekend * 100)}% of your listening fell on weekends`, score: weekend })
  if (topFiveShare > 0.45) {
    result.push({ title: 'Loyalist', detail: `Your top 5 artists were ${Math.round(topFiveShare * 100)}% of your listening time`, score: topFiveShare })
  }
  if (variety > 0.12) result.push({ title: 'Explorer', detail: `${totals.artists.toLocaleString()} different artists`, score: variety * 3 })
  if (totals.activeDays >= 330) result.push({ title: 'Every single day', detail: `You listened on ${totals.activeDays} days`, score: 1 })

  return result
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ title, detail }) => ({ title, detail }))
}
