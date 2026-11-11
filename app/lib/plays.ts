import { bumpDataVersion } from './cache.ts'
import { db } from './db.ts'
import { userTimeZone } from './timezone.ts'

export interface NewPlay {
  playedAt: number
  trackUri: string | null
  trackName: string
  artistName: string
  albumName: string | null
  msPlayed: number
  msPlayedEstimated?: boolean
  contextType?: string | null
  contextUri?: string | null
  skipped?: boolean | null
  reasonEnd?: string | null
  platform?: string | null
}

// The same stream can arrive from different places: the extended export, the basic (1-year) export, and
// the recently-played sync. Their timestamps differ by seconds (the basic export rounds to the minute),
// so an incoming play is matched to the *nearest* existing play of the same track from a different
// source or format within 2 minutes. Each existing play absorbs at most one incoming play, so a song
// you genuinely played twice in a row isn't collapsed into one.
const DEDUPE_WINDOW_MS = 120_000

const findDuplicates = db.query<{ id: number }, Record<string, string | number | null>>(
  `SELECT id FROM plays
   WHERE user_id = $user
     AND played_at BETWEEN $playedAt - ${DEDUPE_WINDOW_MS} AND $playedAt + ${DEDUPE_WINDOW_MS}
     AND (source != $source OR (track_uri IS NULL) != ($trackUri IS NULL))
     AND (track_uri = $trackUri OR (track_name = $trackName AND artist_name = $artistName))
   ORDER BY abs(played_at - $playedAt)`,
)

const insertPlay = db.query(
  `INSERT OR IGNORE INTO plays
     (user_id, played_at, local_day, local_hour, local_weekday, track_uri, track_name, artist_name, album_name, ms_played,
      ms_played_estimated, context_type, context_uri, source, skipped, reason_end, platform)
   VALUES ($user, $playedAt, $localDay, $localHour, $localWeekday, $trackUri, $trackName, $artistName, $albumName, $msPlayed,
      $estimated, $contextType, $contextUri, $source, $skipped, $reasonEnd, $platform)`,
)

/** Inserts plays in one transaction and returns how many were new. */
export function insertPlays(userId: string, source: 'history' | 'sync', plays: NewPlay[]): number {
  let timeZone = userTimeZone(userId)
  return db.transaction(() => {
    let inserted = 0
    let claimed = new Set<number>()
    for (let play of plays) {
      let key = {
        user: userId,
        playedAt: play.playedAt,
        source,
        trackUri: play.trackUri,
        trackName: play.trackName,
        artistName: play.artistName,
      }
      let duplicate = findDuplicates.all(key).find((row) => !claimed.has(row.id))
      if (duplicate) {
        claimed.add(duplicate.id)
        continue
      }

      let local = Temporal.Instant.fromEpochMilliseconds(play.playedAt).toZonedDateTimeISO(timeZone)
      inserted += insertPlay.run({
        ...key,
        localDay: local.toPlainDate().toString(),
        localHour: local.hour,
        localWeekday: local.dayOfWeek - 1,
        albumName: play.albumName,
        msPlayed: play.msPlayed,
        estimated: play.msPlayedEstimated ? 1 : 0,
        contextType: play.contextType ?? null,
        contextUri: play.contextUri ?? null,
        skipped: play.skipped == null ? null : play.skipped ? 1 : 0,
        reasonEnd: play.reasonEnd ?? null,
        platform: play.platform ?? null,
      }).changes
    }
    if (inserted > 0) bumpDataVersion()
    return inserted
  })()
}

export function recordImport(userId: string, filename: string, read: number, inserted: number) {
  db.query('INSERT INTO imports (user_id, filename, rows_read, rows_inserted) VALUES (?, ?, ?, ?)').run(
    userId,
    filename,
    read,
    inserted,
  )
}

export interface ImportSummary {
  id: number
  filename: string
  rowsRead: number
  rowsInserted: number
  createdAt: number
}

export function listImports(userId: string): ImportSummary[] {
  return db
    .query<ImportSummary, [string]>(
      `SELECT id, filename, rows_read AS rowsRead, rows_inserted AS rowsInserted, created_at AS createdAt
       FROM imports WHERE user_id = ? ORDER BY id DESC LIMIT 25`,
    )
    .all(userId)
}

export interface DataCoverage {
  total: number
  fromHistory: number
  fromSync: number
  first: number | null
  last: number | null
}

export function getCoverage(userId: string): DataCoverage {
  return db
    .query<DataCoverage, [string]>(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE source = 'history') AS fromHistory,
              count(*) FILTER (WHERE source = 'sync') AS fromSync,
              min(played_at) AS first, max(played_at) AS last
       FROM plays WHERE user_id = ?`,
    )
    .get(userId)!
}
