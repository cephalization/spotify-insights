import { memo } from './cache.ts'
import { db } from './db.ts'
import { MIN_STREAM_MS, type TopItem } from './stats.ts'

// Lifetime view of one artist. Artists are keyed by name, which is all the export provides.

export interface ArtistProfile {
  name: string
  imageUrl: string | null
  uri: string | null
  genres: string[]
  plays: number
  ms: number
  tracks: number
  firstPlayed: number
  lastPlayed: number
  firstTrack: string
  firstTrackUri: string | null
  rank: number
  months: { key: string; ms: number }[]
  topTracks: TopItem[]
  topAlbums: TopItem[]
}

export function getArtistProfile(userId: string, name: string): ArtistProfile | null {
  return memo(`artist:${userId}:${name}`, () => {
    let params = { user: userId, name }
    let summary = db
      .query<
        { plays: number; ms: number; tracks: number; firstPlayed: number; lastPlayed: number; imageUrl: string | null; uri: string | null; genres: string | null },
        typeof params
      >(
        `SELECT count(*) FILTER (WHERE p.ms_played >= ${MIN_STREAM_MS}) AS plays, sum(p.ms_played) AS ms,
                count(DISTINCT coalesce(p.track_uri, p.track_name)) AS tracks,
                min(p.played_at) AS firstPlayed, max(p.played_at) AS lastPlayed,
                coalesce(max(a.image_url), max(t.image_url)) AS imageUrl,
                -- A track's first artist can differ from this name (features), so only trust a matching one.
                coalesce(max(a.uri), max(CASE WHEN t.artist_name = p.artist_name OR t.artist_name LIKE p.artist_name || ', %' THEN t.artist_uri END)) AS uri,
                max(a.genres) AS genres
         FROM plays p
           LEFT JOIN tracks t ON t.uri = p.track_uri
           LEFT JOIN artists a ON a.uri = t.artist_uri AND a.name = p.artist_name
         WHERE p.user_id = $user AND p.artist_name = $name`,
      )
      .get(params)
    if (!summary || summary.ms === null) return null

    let first = db
      .query<{ track: string; uri: string | null }, typeof params>(
        'SELECT track_name AS track, track_uri AS uri FROM plays WHERE user_id = $user AND artist_name = $name ORDER BY played_at LIMIT 1',
      )
      .get(params)!

    // Rank among all artists by lifetime listening time (totals are cached for every artist at once).
    let rank = artistTotals(userId).filter((total) => total > summary.ms).length + 1

    let months = db
      .query<{ key: string; ms: number }, typeof params>(
        `SELECT substr(local_day, 1, 7) AS key, sum(ms_played) AS ms FROM plays
         WHERE user_id = $user AND artist_name = $name GROUP BY key ORDER BY key`,
      )
      .all(params)

    let topTracks = db
      .query<TopItem, typeof params>(
        `SELECT coalesce(p.track_uri, p.track_name) AS key, max(p.track_name) AS name, max(p.album_name) AS subtitle, max(t.album_uri) AS subtitleUri,
                max(t.image_url) AS imageUrl, max(p.track_uri) AS uri,
                count(*) FILTER (WHERE p.ms_played >= ${MIN_STREAM_MS}) AS plays, sum(p.ms_played) AS ms
         FROM plays p LEFT JOIN tracks t ON t.uri = p.track_uri
         WHERE p.user_id = $user AND p.artist_name = $name
         GROUP BY key HAVING plays > 0 ORDER BY plays DESC LIMIT 15`,
      )
      .all(params)

    let topAlbums = db
      .query<TopItem, typeof params>(
        `SELECT p.album_name AS key, p.album_name AS name, count(DISTINCT p.track_name) || ' tracks played' AS subtitle,
                max(t.image_url) AS imageUrl, max(t.album_uri) AS uri,
                count(*) FILTER (WHERE p.ms_played >= ${MIN_STREAM_MS}) AS plays, sum(p.ms_played) AS ms
         FROM plays p LEFT JOIN tracks t ON t.uri = p.track_uri
         WHERE p.user_id = $user AND p.artist_name = $name AND p.album_name IS NOT NULL
         GROUP BY p.album_name HAVING plays > 0 ORDER BY plays DESC LIMIT 8`,
      )
      .all(params)

    return {
      name,
      imageUrl: summary.imageUrl,
      uri: summary.uri,
      genres: summary.genres ? (JSON.parse(summary.genres) as string[]) : [],
      plays: summary.plays,
      ms: summary.ms,
      tracks: summary.tracks,
      firstPlayed: summary.firstPlayed,
      lastPlayed: summary.lastPlayed,
      firstTrack: first.track,
      firstTrackUri: first.uri,
      rank,
      months: fillMonths(months, (key) => ({ key, ms: 0 })),
      topTracks,
      topAlbums,
    }
  })
}

/** Continuous month series from the first to the last month with plays. */
export function fillMonths<T extends { key: string }>(rows: T[], empty: (key: string) => T): T[] {
  if (rows.length === 0) return []
  let byKey = new Map(rows.map((row) => [row.key, row]))
  let cursor = Temporal.PlainYearMonth.from(rows[0]!.key)
  let end = Temporal.PlainYearMonth.from(rows.at(-1)!.key)
  let result: T[] = []
  while (Temporal.PlainYearMonth.compare(cursor, end) <= 0) {
    let key = cursor.toString()
    result.push(byKey.get(key) ?? empty(key))
    cursor = cursor.add({ months: 1 })
  }
  return result
}

/** Lifetime listening time of every artist, descending. One scan, shared by every artist page. */
function artistTotals(userId: string): number[] {
  return memo(`artist-totals:${userId}`, () =>
    db
      .query<{ ms: number }, [string]>('SELECT sum(ms_played) AS ms FROM plays WHERE user_id = ? GROUP BY artist_name ORDER BY ms DESC')
      .all(userId)
      .map((row) => row.ms),
  )
}
