import { db } from './db.ts'
import { routes } from '../routes.ts'
import { spotifyHref } from '../ui/format.ts'

// Every play, newest first, paged with a keyset cursor on (played_at, id) so page 5,000 is as cheap as
// page 1 (the plays_user_time index already carries the rowid). Rows are sent pre-formatted: the
// browser island only lays them out.

export const HISTORY_PAGE_SIZE = 100

export interface HistoryRow {
  id: number
  day: string
  dayLabel: string
  time: string
  trackName: string
  trackHref: string
  artistName: string
  artistHref: string
  albumName: string | null
  albumHref: string | null
  imageUrl: string | null
  contextName: string | null
  contextHref: string | null
  played: string
  skipped: boolean
}

export interface HistoryPage {
  rows: HistoryRow[]
  /** Cursor for the next (older) page, or null at the very first play. */
  next: string | null
}

interface PlayRow {
  id: number
  playedAt: number
  trackUri: string | null
  trackName: string
  artistName: string
  albumName: string | null
  msPlayed: number
  estimated: number
  skipped: number | null
  contextType: string | null
  contextUri: string | null
  contextName: string | null
  imageUrl: string | null
  albumUri: string | null
}

const query = () =>
  db.query<PlayRow, [string, number, number, number]>(
    `SELECT p.id, p.played_at AS playedAt, p.track_uri AS trackUri, p.track_name AS trackName,
            p.artist_name AS artistName, p.album_name AS albumName, p.ms_played AS msPlayed,
            p.ms_played_estimated AS estimated, p.skipped, p.context_type AS contextType, p.context_uri AS contextUri,
            c.name AS contextName, t.image_url AS imageUrl, t.album_uri AS albumUri
     FROM plays p
     LEFT JOIN tracks t ON t.uri = p.track_uri
     LEFT JOIN contexts c ON c.uri = p.context_uri
     WHERE p.user_id = ?1 AND (p.played_at < ?2 OR (p.played_at = ?2 AND p.id < ?3))
     ORDER BY p.played_at DESC, p.id DESC
     LIMIT ?4`,
  )

/** "1730000000000.123" → [playedAt, id]; anything invalid starts from the newest play. */
export function parseCursor(value: string | null): [number, number] {
  let match = value?.match(/^(\d+)\.(\d+)$/)
  return match ? [Number(match[1]), Number(match[2])] : [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]
}

/** The viewer's IANA time zone if it's valid, otherwise the server's. */
export function resolveTimeZone(value: string | null | undefined): string {
  if (value) {
    try {
      return Temporal.Now.zonedDateTimeISO(value).timeZoneId
    } catch {}
  }
  return Temporal.Now.timeZoneId()
}

/** Cursor that starts at the end of a calendar day in the viewer's time zone. */
export function cursorForDate(value: string | null, timeZone = Temporal.Now.timeZoneId()): string | null {
  if (!value) return null
  try {
    let date = Temporal.PlainDate.from(value)
    let end = date.add({ days: 1 }).toZonedDateTime({ timeZone }).epochMilliseconds
    return `${end}.0`
  } catch {
    return null
  }
}

const dayLabels = new Map<string, string>()

function dayLabel(day: string) {
  let label = dayLabels.get(day)
  if (!label) {
    label = Temporal.PlainDate.from(day).toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
    if (dayLabels.size > 5000) dayLabels.clear()
    dayLabels.set(day, label)
  }
  return label
}

function clock(ms: number) {
  let seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/**
 * Days and times are computed in the viewer's time zone from the play's instant, not from the stored
 * local_day (which is in the server's zone), so a play at 11pm in New York isn't filed under tomorrow.
 */
export function getHistoryPage(
  userId: string,
  cursor: string | null,
  timeZone = Temporal.Now.timeZoneId(),
  limit = HISTORY_PAGE_SIZE,
): HistoryPage {
  let [before, beforeId] = parseCursor(cursor)
  // One extra row tells us whether an older page exists.
  let plays = query().all(userId, before, beforeId, limit + 1)
  let more = plays.length > limit
  if (more) plays = plays.slice(0, limit)

  let rows = plays.map((play): HistoryRow => {
    let search = `${play.trackName} ${play.artistName}`
    let album = play.albumName ?? null
    let local = Temporal.Instant.fromEpochMilliseconds(play.playedAt).toZonedDateTimeISO(timeZone)
    let day = local.toPlainDate().toString()
    return {
      id: play.id,
      day,
      dayLabel: dayLabel(day),
      time: local.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit' }),
      trackName: play.trackName,
      trackHref: spotifyHref(play.trackUri, search),
      artistName: play.artistName,
      artistHref: routes.explore.artist.href({ name: play.artistName }),
      albumName: album,
      albumHref: album ? spotifyHref(play.albumUri, `${album} ${play.artistName}`) : null,
      imageUrl: play.imageUrl,
      contextName: play.contextType === 'playlist' ? play.contextName : null,
      contextHref: play.contextType === 'playlist' && play.contextName ? spotifyHref(play.contextUri, play.contextName) : null,
      played: `${play.estimated ? '~' : ''}${clock(play.msPlayed)}`,
      skipped: play.skipped === 1,
    }
  })

  let last = plays.at(-1)
  return { rows, next: more && last ? `${last.playedAt}.${last.id}` : null }
}
