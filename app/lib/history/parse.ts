import { isZip, readZip } from './zip.ts'

// Spotify's privacy export ships in two flavours:
//  - "Extended streaming history" (Streaming_History_Audio_*.json): every stream since account
//    creation, with track URIs, ms played, skip and shuffle flags.
//  - "Account data" (StreamingHistory_music_*.json): only the last year, no URIs.
// Both are normalized into HistoryPlay. Podcasts, audiobooks and video are skipped.

export interface HistoryPlay {
  playedAt: number
  trackUri: string | null
  trackName: string
  artistName: string
  albumName: string | null
  msPlayed: number
  skipped: boolean | null
  reasonEnd: string | null
  platform: string | null
}

interface ExtendedRow {
  ts: string
  ms_played: number
  platform?: string | null
  master_metadata_track_name: string | null
  master_metadata_album_artist_name: string | null
  master_metadata_album_album_name: string | null
  spotify_track_uri: string | null
  reason_end?: string | null
  skipped?: boolean | null
}

interface BasicRow {
  endTime: string
  artistName: string
  trackName: string
  msPlayed: number
}

export function parseHistoryJson(text: string): HistoryPlay[] {
  let rows = JSON.parse(text) as unknown
  if (!Array.isArray(rows)) throw new Error('Expected a JSON array of streams')

  let plays: HistoryPlay[] = []
  for (let row of rows as (ExtendedRow | BasicRow)[]) {
    if ('ts' in row) {
      if (!row.master_metadata_track_name || !row.master_metadata_album_artist_name) continue
      plays.push({
        playedAt: Date.parse(row.ts),
        trackUri: row.spotify_track_uri,
        trackName: row.master_metadata_track_name,
        artistName: row.master_metadata_album_artist_name,
        albumName: row.master_metadata_album_album_name,
        msPlayed: row.ms_played,
        skipped: row.skipped ?? null,
        reasonEnd: row.reason_end ?? null,
        platform: row.platform ?? null,
      })
    } else if ('endTime' in row) {
      if (!row.trackName || row.artistName === 'Unknown Artist') continue
      plays.push({
        // "2024-03-01 14:02" in UTC, without a zone designator.
        playedAt: Date.parse(`${row.endTime.replace(' ', 'T')}:00Z`),
        trackUri: null,
        trackName: row.trackName,
        artistName: row.artistName,
        albumName: null,
        msPlayed: row.msPlayed,
        skipped: null,
        reasonEnd: null,
        platform: null,
      })
    }
  }
  return plays.filter((play) => Number.isFinite(play.playedAt))
}

const HISTORY_FILE = /(Streaming_History_Audio_|StreamingHistory_?music_|StreamingHistory\d)[^/]*\.json$/i

export function isHistoryFileName(name: string) {
  return HISTORY_FILE.test(name)
}

export interface HistoryFile {
  name: string
  plays: HistoryPlay[]
}

/** Accepts a single JSON file or the whole export ZIP and returns every history file inside. */
export function parseHistoryUpload(name: string, bytes: Uint8Array): HistoryFile[] {
  if (isZip(bytes)) {
    return readZip(bytes)
      .filter((entry) => isHistoryFileName(entry.name))
      .map((entry) => ({ name: entry.name, plays: parseHistoryJson(new TextDecoder().decode(entry.read())) }))
  }
  return [{ name, plays: parseHistoryJson(new TextDecoder().decode(bytes)) }]
}
