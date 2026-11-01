import { memo } from './cache.ts'
import { db } from './db.ts'
import { bucketKeys, type Bucket, type DateRange } from './range.ts'

// All dashboard numbers come from the local plays table. A "play" follows Spotify's own definition
// of a stream: 30 seconds or more. Listening time counts every stream, however short.

export const MIN_STREAM_MS = 30_000

export type SortBy = 'plays' | 'time'

export interface Totals {
  plays: number
  ms: number
  tracks: number
  artists: number
  albums: number
  activeDays: number
  skipRate: number | null
}

export interface TopItem {
  key: string
  name: string
  subtitle: string | null
  imageUrl: string | null
  uri: string | null
  /** Spotify URI of what the subtitle names, when it's a linkable item such as an album. */
  subtitleUri?: string | null
  plays: number
  ms: number
}

export interface TimelinePoint {
  key: string
  plays: number
  ms: number
}

// Local calendar fields are computed with Temporal at insert time, so SQLite never has to guess the
// time zone (its 'localtime' modifier can disagree with the JS runtime).
const bucketSql: Record<Bucket, string> = {
  day: 'local_day',
  week: `date(local_day, '-6 days', 'weekday 1')`,
  month: `substr(local_day, 1, 7)`,
}

const orderSql: Record<SortBy, string> = {
  plays: 'plays DESC, ms DESC',
  time: 'ms DESC, plays DESC',
}

type RangeParams = { user: string; from: number; to: number }

function params(userId: string, range: DateRange): RangeParams {
  return { user: userId, from: range.from, to: range.to }
}

const WHERE = `p.user_id = $user AND p.played_at >= $from AND p.played_at < $to`

/** Memoizes a query function on its arguments until the underlying data changes (see cache.ts). */
function cached<A extends unknown[], R>(name: string, query: (...args: A) => R) {
  return (...args: A): R => memo(`${name}:${JSON.stringify(args)}`, () => query(...args))
}

function getTotalsQuery(userId: string, range: DateRange): Totals {
  return db
    .query<Totals, RangeParams>(
      `SELECT
         count(*) FILTER (WHERE ms_played >= ${MIN_STREAM_MS}) AS plays,
         coalesce(sum(ms_played), 0) AS ms,
         count(DISTINCT coalesce(track_uri, track_name || '|' || artist_name)) AS tracks,
         count(DISTINCT artist_name) AS artists,
         count(DISTINCT album_name || '|' || artist_name) AS albums,
         count(DISTINCT local_day) AS activeDays,
         avg(skipped) AS skipRate
       FROM plays p WHERE ${WHERE}`,
    )
    .get(params(userId, range))!
}

function getTopTracksQuery(userId: string, range: DateRange, sort: SortBy = 'plays', limit = 50): TopItem[] {
  return db
    .query<TopItem, RangeParams & { limit: number }>(
      `SELECT coalesce(p.track_uri, p.track_name || '|' || p.artist_name) AS key,
              max(p.track_name) AS name,
              max(p.artist_name) AS subtitle,
              max(t.image_url) AS imageUrl,
              max(p.track_uri) AS uri,
              count(*) FILTER (WHERE p.ms_played >= ${MIN_STREAM_MS}) AS plays,
              sum(p.ms_played) AS ms
       FROM plays p LEFT JOIN tracks t ON t.uri = p.track_uri
       WHERE ${WHERE}
       GROUP BY key HAVING plays > 0
       ORDER BY ${orderSql[sort]} LIMIT $limit`,
    )
    .all({ ...params(userId, range), limit })
}

function getTopArtistsQuery(userId: string, range: DateRange, sort: SortBy = 'plays', limit = 50): TopItem[] {
  return db
    .query<TopItem, RangeParams & { limit: number }>(
      `SELECT p.artist_name AS key,
              p.artist_name AS name,
              count(DISTINCT coalesce(p.track_uri, p.track_name)) || ' tracks' AS subtitle,
              coalesce(max(a.image_url), max(t.image_url)) AS imageUrl,
              max(t.artist_uri) AS uri,
              count(*) FILTER (WHERE p.ms_played >= ${MIN_STREAM_MS}) AS plays,
              sum(p.ms_played) AS ms
       FROM plays p
         LEFT JOIN tracks t ON t.uri = p.track_uri
         LEFT JOIN artists a ON a.uri = t.artist_uri AND a.name = p.artist_name
       WHERE ${WHERE}
       GROUP BY p.artist_name HAVING plays > 0
       ORDER BY ${orderSql[sort]} LIMIT $limit`,
    )
    .all({ ...params(userId, range), limit })
}

function getTopAlbumsQuery(userId: string, range: DateRange, sort: SortBy = 'plays', limit = 50): TopItem[] {
  return db
    .query<TopItem, RangeParams & { limit: number }>(
      `SELECT p.album_name || '|' || p.artist_name AS key,
              p.album_name AS name,
              p.artist_name AS subtitle,
              max(t.image_url) AS imageUrl,
              max(t.album_uri) AS uri,
              count(*) FILTER (WHERE p.ms_played >= ${MIN_STREAM_MS}) AS plays,
              sum(p.ms_played) AS ms
       FROM plays p LEFT JOIN tracks t ON t.uri = p.track_uri
       WHERE ${WHERE} AND p.album_name IS NOT NULL
       GROUP BY p.album_name, p.artist_name HAVING plays > 0
       ORDER BY ${orderSql[sort]} LIMIT $limit`,
    )
    .all({ ...params(userId, range), limit })
}

/**
 * Playlist attribution only exists for plays captured by the recently-played sync: the privacy
 * export doesn't record what you were listening *from*.
 */
function getTopPlaylistsQuery(userId: string, range: DateRange, sort: SortBy = 'plays', limit = 50): TopItem[] {
  return db
    .query<TopItem, RangeParams & { limit: number }>(
      `SELECT p.context_uri AS key,
              coalesce(c.name, 'Unavailable playlist') AS name,
              c.owner_name AS subtitle,
              c.image_url AS imageUrl,
              p.context_uri AS uri,
              count(*) FILTER (WHERE p.ms_played >= ${MIN_STREAM_MS}) AS plays,
              sum(p.ms_played) AS ms
       FROM plays p LEFT JOIN contexts c ON c.uri = p.context_uri
       WHERE ${WHERE} AND p.context_type = 'playlist'
       GROUP BY p.context_uri HAVING plays > 0
       ORDER BY ${orderSql[sort]} LIMIT $limit`,
    )
    .all({ ...params(userId, range), limit })
}

function getTimelineQuery(userId: string, range: DateRange): TimelinePoint[] {
  let rows = db
    .query<TimelinePoint, RangeParams>(
      `SELECT ${bucketSql[range.bucket]} AS key,
              count(*) FILTER (WHERE ms_played >= ${MIN_STREAM_MS}) AS plays,
              sum(ms_played) AS ms
       FROM plays p WHERE ${WHERE}
       GROUP BY key`,
    )
    .all(params(userId, range))

  let byKey = new Map(rows.map((row) => [row.key, row]))
  return bucketKeys(range).map((key) => byKey.get(key) ?? { key, plays: 0, ms: 0 })
}

/** 7 × 24 grid of listening time, Monday first. */
function getHeatmapQuery(userId: string, range: DateRange): number[][] {
  let grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0))
  let rows = db
    .query<{ weekday: number; hour: number; ms: number }, RangeParams>(
      `SELECT local_weekday AS weekday, local_hour AS hour, sum(ms_played) AS ms
       FROM plays p WHERE ${WHERE}
       GROUP BY weekday, hour`,
    )
    .all(params(userId, range))
  for (let row of rows) grid[row.weekday]![row.hour] = row.ms
  return grid
}

function getPlaylistAttributionCoverageQuery(userId: string, range: DateRange) {
  return db
    .query<{ synced: number; total: number }, RangeParams>(
      `SELECT count(*) FILTER (WHERE source = 'sync') AS synced, count(*) AS total
       FROM plays p WHERE ${WHERE}`,
    )
    .get(params(userId, range))!
}

export const getTotals = cached('getTotals', getTotalsQuery)
export const getTopTracks = cached('getTopTracks', getTopTracksQuery)
export const getTopArtists = cached('getTopArtists', getTopArtistsQuery)
export const getTopAlbums = cached('getTopAlbums', getTopAlbumsQuery)
export const getTopPlaylists = cached('getTopPlaylists', getTopPlaylistsQuery)
export const getTimeline = cached('getTimeline', getTimelineQuery)
export const getHeatmap = cached('getHeatmap', getHeatmapQuery)
export const getPlaylistAttributionCoverage = cached('getPlaylistAttributionCoverage', getPlaylistAttributionCoverageQuery)
