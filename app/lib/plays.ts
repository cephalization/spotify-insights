import { bumpDataVersion } from './cache.ts'
import { db } from './db.ts'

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

// The export and the recently-played API describe the same stream with timestamps that can differ by
// a few seconds, so a play is skipped if the *other* source already has that track within 2 minutes.
const DEDUPE_WINDOW_MS = 120_000

const insertPlay = db.query(
  `INSERT OR IGNORE INTO plays
     (user_id, played_at, local_day, local_hour, local_weekday, track_uri, track_name, artist_name, album_name, ms_played,
      ms_played_estimated, context_type, context_uri, source, skipped, reason_end, platform)
   SELECT $user, $playedAt, $localDay, $localHour, $localWeekday, $trackUri, $trackName, $artistName, $albumName, $msPlayed,
      $estimated, $contextType, $contextUri, $source, $skipped, $reasonEnd, $platform
   WHERE NOT EXISTS (
     SELECT 1 FROM plays
     WHERE user_id = $user AND source != $source
       AND played_at BETWEEN $playedAt - ${DEDUPE_WINDOW_MS} AND $playedAt + ${DEDUPE_WINDOW_MS}
       AND (track_uri = $trackUri OR (track_name = $trackName AND artist_name = $artistName))
   )`,
)

/** Inserts plays in one transaction and returns how many were new. */
export function insertPlays(userId: string, source: 'history' | 'sync', plays: NewPlay[]): number {
  let timeZone = Temporal.Now.timeZoneId()
  return db.transaction(() => {
    let inserted = 0
    for (let play of plays) {
      let local = Temporal.Instant.fromEpochMilliseconds(play.playedAt).toZonedDateTimeISO(timeZone)
      inserted += insertPlay.run({
        user: userId,
        playedAt: play.playedAt,
        localDay: local.toPlainDate().toString(),
        localHour: local.hour,
        localWeekday: local.dayOfWeek - 1,
        trackUri: play.trackUri,
        trackName: play.trackName,
        artistName: play.artistName,
        albumName: play.albumName,
        msPlayed: play.msPlayed,
        estimated: play.msPlayedEstimated ? 1 : 0,
        contextType: play.contextType ?? null,
        contextUri: play.contextUri ?? null,
        source,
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
