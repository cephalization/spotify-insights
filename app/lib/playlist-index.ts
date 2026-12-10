import { bumpDataVersion } from './cache.ts'
import { upsertTrack } from './catalog.ts'
import { db } from './db.ts'
import { createSpotifyClient, pickImage, SpotifyApiError, type SpotifyClient } from './spotify/client.ts'
import type { SpotifyPlaylist, SpotifyTrack } from './spotify/types.ts'

// "In N of your playlists" needs to know what's in each playlist, and there's no reverse lookup in the
// API. So keep a local index of the user's own playlists (the only ones Dev Mode lets us read) and
// their tracks. A refresh lists the playlists (a request or two) and re-reads only those whose
// snapshot_id changed, so after the first run it costs a handful of requests a day. Each playlist is
// committed as it's read, so an interrupted refresh resumes where it stopped.

const REFRESH_EVERY_MS = 24 * 60 * 60_000
/** After a failed refresh, wait this long before trying again. */
const RETRY_AFTER_MS = 60 * 60_000
const STATE_KEY = 'playlist_index:'

export interface PlaylistIndexStatus {
  running: boolean
  indexedAt: number | null
  error?: string
}

const running = new Map<string, Promise<PlaylistIndexStatus>>()
const errors = new Map<string, string>()
const failedAt = new Map<string, number>()

function lastIndexed(userId: string): number | null {
  let row = db.query<{ value: string }, [string]>('SELECT value FROM app_state WHERE key = ?').get(STATE_KEY + userId)
  return row ? Number(row.value) : null
}

export function playlistIndexStatus(userId: string): PlaylistIndexStatus {
  return { running: running.has(userId), indexedAt: lastIndexed(userId), error: errors.get(userId) }
}

/** Refreshes the index in the background if it's missing or a day old. Never throws. */
export function ensurePlaylistIndex(userId: string, client?: SpotifyClient, now = Date.now()): Promise<PlaylistIndexStatus> {
  let existing = running.get(userId)
  if (existing) return existing
  let indexedAt = lastIndexed(userId)
  if (indexedAt && now - indexedAt < REFRESH_EVERY_MS) return Promise.resolve(playlistIndexStatus(userId))
  if (now - (failedAt.get(userId) ?? 0) < RETRY_AFTER_MS) return Promise.resolve(playlistIndexStatus(userId))

  let run = refresh(userId, client ?? createSpotifyClient(userId)).finally(() => running.delete(userId))
  running.set(userId, run)
  return run
}

async function refresh(userId: string, client: SpotifyClient): Promise<PlaylistIndexStatus> {
  try {
    let me = await client.me()
    let readable = (await client.myPlaylists()).filter((playlist) => playlist.owner.id === me.id || playlist.collaborative)

    let known = new Map(
      db
        .query<{ uri: string; snapshot: string | null; indexedAt: number | null }, [string]>(
          'SELECT uri, snapshot_id AS snapshot, indexed_at AS indexedAt FROM user_playlists WHERE user_id = ?',
        )
        .all(userId)
        .map((row) => [row.uri, row]),
    )

    // Playlists that were deleted or unfollowed drop out (their tracks cascade).
    let keep = new Set(readable.map((playlist) => playlist.uri))
    let removed = [...known.keys()].filter((uri) => !keep.has(uri))
    if (removed.length) {
      let remove = db.query('DELETE FROM user_playlists WHERE user_id = ? AND uri = ?')
      db.transaction(() => removed.forEach((uri) => remove.run(userId, uri)))()
      bumpDataVersion()
    }

    for (let playlist of readable) {
      let previous = known.get(playlist.uri)
      let unchanged = previous?.indexedAt && playlist.snapshot_id && previous.snapshot === playlist.snapshot_id
      if (unchanged) continue
      let tracks: SpotifyTrack[]
      try {
        tracks = await client.playlistTracks(playlist.id)
      } catch (error) {
        // A playlist that vanished or turned unreadable mid-refresh: skip it, keep going.
        if (error instanceof SpotifyApiError && [403, 404].includes(error.status)) continue
        throw error
      }
      savePlaylist(userId, playlist, tracks)
    }

    db.query('INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(
      STATE_KEY + userId,
      String(Date.now()),
    )
    errors.delete(userId)
    failedAt.delete(userId)
  } catch (error) {
    // Background work never throws out of its entry point; the next refresh resumes from here.
    let message = (error as Error).message ?? String(error)
    errors.set(userId, message)
    failedAt.set(userId, Date.now())
    console.warn(`[playlist-index] ${userId}: ${message}`)
  }
  return { ...playlistIndexStatus(userId), running: false }
}

const knownTrack = db.query<{ found: number }, [string]>('SELECT 1 AS found FROM tracks WHERE uri = ?')

function savePlaylist(userId: string, playlist: SpotifyPlaylist, tracks: SpotifyTrack[]) {
  let trackUris = tracks.map((track) => track.uri)
  db.transaction(() => {
    // Songs you've never played are in no other table: keep their credits (the artist web needs to
    // know who's on each playlist) without overwriting richer rows.
    for (let track of tracks) if (!knownTrack.get(track.uri)) upsertTrack(track)
    db.query(
      `INSERT INTO user_playlists (user_id, uri, name, image_url, snapshot_id, indexed_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, uri) DO UPDATE SET name = excluded.name, image_url = excluded.image_url,
         snapshot_id = excluded.snapshot_id, indexed_at = excluded.indexed_at`,
    ).run(userId, playlist.uri, playlist.name, pickImage(playlist.images, 64), playlist.snapshot_id ?? null, Date.now())
    db.query('DELETE FROM playlist_tracks WHERE user_id = ? AND playlist_uri = ?').run(userId, playlist.uri)
    let insert = db.query('INSERT OR IGNORE INTO playlist_tracks (user_id, playlist_uri, track_uri) VALUES (?, ?, ?)')
    for (let uri of trackUris) insert.run(userId, playlist.uri, uri)
  })()
  bumpDataVersion()
}

export interface PlaylistRef {
  uri: string
  name: string
  imageUrl: string | null
}

/** The user's own playlists that contain this track (by URI). */
export function playlistsContaining(userId: string, trackUri: string): PlaylistRef[] {
  return db
    .query<PlaylistRef, [string, string]>(
      `SELECT p.uri, p.name, p.image_url AS imageUrl FROM playlist_tracks t
       JOIN user_playlists p ON p.user_id = t.user_id AND p.uri = t.playlist_uri
       WHERE t.user_id = ? AND t.track_uri = ? ORDER BY p.name COLLATE NOCASE`,
    )
    .all(userId, trackUri)
}
