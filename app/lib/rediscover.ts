import { memo } from './cache.ts'
import { db } from './db.ts'
import { MIN_STREAM_MS } from './stats.ts'

// Things a long history makes possible: songs you loved and stopped playing, and what you were
// listening to on this date in earlier years.

export interface ForgottenTrack {
  key: string
  name: string
  artist: string
  uri: string | null
  imageUrl: string | null
  plays: number
  peakYear: string
  lastPlayed: number
}

const DAY = 86_400_000

/** Tracks played at least `minPlays` times that you haven't touched for `quietDays`. */
export function getForgottenFavorites(
  userId: string,
  { limit = 50, minPlays = 8, quietDays = 180, now = Date.now() } = {},
): ForgottenTrack[] {
  let quietSince = now - quietDays * DAY
  return memo(`forgotten:${userId}:${limit}:${minPlays}:${quietDays}:${Math.floor(now / DAY)}`, () =>
    db
      .query<ForgottenTrack, { user: string; quietSince: number; minPlays: number; limit: number }>(
        `WITH per_track AS (
           SELECT coalesce(p.track_uri, p.track_name || '|' || p.artist_name) AS key,
                  max(p.track_name) AS name, max(p.artist_name) AS artist, max(p.track_uri) AS uri,
                  max(t.image_url) AS imageUrl,
                  count(*) FILTER (WHERE p.ms_played >= ${MIN_STREAM_MS}) AS plays,
                  max(p.played_at) AS lastPlayed
           FROM plays p LEFT JOIN tracks t ON t.uri = p.track_uri
           WHERE p.user_id = $user
           GROUP BY key
           HAVING plays >= $minPlays AND lastPlayed < $quietSince
         ),
         peak AS (
           SELECT coalesce(track_uri, track_name || '|' || artist_name) AS key, substr(local_day, 1, 4) AS year,
                  row_number() OVER (PARTITION BY coalesce(track_uri, track_name || '|' || artist_name) ORDER BY count(*) DESC) AS rank
           FROM plays WHERE user_id = $user AND ms_played >= ${MIN_STREAM_MS}
             AND coalesce(track_uri, track_name || '|' || artist_name) IN (SELECT key FROM per_track)
           GROUP BY key, year
         )
         SELECT per_track.*, peak.year AS peakYear
         FROM per_track JOIN peak ON peak.key = per_track.key AND peak.rank = 1
         ORDER BY plays DESC LIMIT $limit`,
      )
      .all({ user: userId, quietSince, minPlays, limit }),
  )
}

export interface OnThisDayYear {
  year: string
  ms: number
  tracks: { name: string; artist: string; uri: string | null; imageUrl: string | null; plays: number }[]
}

/** For each earlier year, the top tracks played on today's month and day. */
export function getOnThisDay(userId: string, today = Temporal.Now.plainDateISO()): OnThisDayYear[] {
  let monthDay = today.toString().slice(5)
  return memo(`onthisday:${userId}:${today}`, () => {
    let rows = db
      .query<
        { year: string; name: string; artist: string; uri: string | null; imageUrl: string | null; plays: number; ms: number },
        [string, string, string]
      >(
        `SELECT substr(p.local_day, 1, 4) AS year, max(p.track_name) AS name, max(p.artist_name) AS artist,
                max(p.track_uri) AS uri, max(t.image_url) AS imageUrl, count(*) AS plays, sum(p.ms_played) AS ms
         FROM plays p LEFT JOIN tracks t ON t.uri = p.track_uri
         WHERE p.user_id = ? AND substr(p.local_day, 6) = ? AND p.local_day < ?
         GROUP BY year, coalesce(p.track_uri, p.track_name || '|' || p.artist_name)
         ORDER BY year DESC, plays DESC, ms DESC`,
      )
      .all(userId, monthDay, today.toString())

    let byYear = new Map<string, OnThisDayYear>()
    for (let row of rows) {
      let entry = byYear.get(row.year) ?? { year: row.year, ms: 0, tracks: [] }
      entry.ms += row.ms
      if (entry.tracks.length < 4) entry.tracks.push({ name: row.name, artist: row.artist, uri: row.uri, imageUrl: row.imageUrl, plays: row.plays })
      byYear.set(row.year, entry)
    }
    return [...byYear.values()]
  })
}
