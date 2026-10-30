import { markContextUnavailable, upsertPlaylistContext, upsertTrack } from './catalog.ts'
import { db } from './db.ts'
import { insertPlays } from './plays.ts'
import {
  createSpotifyClient,
  idFromUri,
  SpotifyApiError,
  SpotifyAuthError,
  SpotifyQuotaError,
  type SpotifyClient,
} from './spotify/client.ts'
import { getUser, listUsersWithTokens, markSynced } from './users.ts'

// Spotify only exposes the last 50 plays, so the only way to build history going forward is to poll.
// Each run: pull recently-played since the cursor, then spend a small, fixed number of single-item
// requests resolving playlist names and backfilling track metadata (art, ISRC) for imported plays.

const ENRICH_TRACKS_PER_RUN = 20
const RESOLVE_CONTEXTS_PER_RUN = 10

export interface SyncResult {
  userId: string
  newPlays: number
  enrichedTracks: number
  resolvedContexts: number
  error?: string
}

const running = new Map<string, Promise<SyncResult>>()

/** Syncs one user; concurrent calls for the same user share a single run. */
export function syncUser(userId: string, client?: SpotifyClient): Promise<SyncResult> {
  let existing = running.get(userId)
  if (existing) return existing
  let run = runSync(userId, client ?? createSpotifyClient(userId)).finally(() => running.delete(userId))
  running.set(userId, run)
  return run
}

async function runSync(userId: string, client: SpotifyClient): Promise<SyncResult> {
  let result: SyncResult = { userId, newPlays: 0, enrichedTracks: 0, resolvedContexts: 0 }
  try {
    let user = getUser(userId)
    let recent = await client.recentlyPlayed(user?.syncCursor)

    for (let item of recent.items) upsertTrack(item.track)
    result.newPlays = insertPlays(
      userId,
      'sync',
      recent.items.map((item) => ({
        playedAt: Date.parse(item.played_at),
        trackUri: item.track.uri,
        trackName: item.track.name,
        artistName: item.track.artists[0]?.name ?? 'Unknown',
        albumName: item.track.album?.name ?? null,
        // recently-played only reports plays over ~30s and doesn't say for how long.
        msPlayed: item.track.duration_ms,
        msPlayedEstimated: true,
        contextType: item.context?.type ?? null,
        contextUri: item.context?.uri ?? null,
      })),
    )

    let newest = Math.max(0, ...recent.items.map((item) => Date.parse(item.played_at)))
    markSynced(userId, newest || null)

    result.resolvedContexts = await resolveContexts(userId, client)
    result.enrichedTracks = await enrichTracks(userId, client)
  } catch (error) {
    if (error instanceof SpotifyAuthError || error instanceof SpotifyQuotaError || error instanceof SpotifyApiError) {
      result.error = error.message
    } else {
      throw error
    }
  }
  return result
}

async function resolveContexts(userId: string, client: SpotifyClient) {
  let pending = db
    .query<{ uri: string }, [string, number]>(
      `SELECT DISTINCT p.context_uri AS uri FROM plays p
       LEFT JOIN contexts c ON c.uri = p.context_uri
       WHERE p.user_id = ? AND p.context_type = 'playlist' AND c.uri IS NULL
       LIMIT ?`,
    )
    .all(userId, RESOLVE_CONTEXTS_PER_RUN)

  let resolved = 0
  for (let { uri } of pending) {
    try {
      upsertPlaylistContext(await client.playlist(idFromUri(uri)))
      resolved++
    } catch (error) {
      if (error instanceof SpotifyApiError && [403, 404].includes(error.status)) {
        markContextUnavailable(uri, 'playlist')
      } else {
        throw error
      }
    }
  }
  return resolved
}

async function enrichTracks(userId: string, client: SpotifyClient) {
  // Most-played tracks first: those are the ones the dashboard shows with art.
  let pending = db
    .query<{ uri: string }, [string, number]>(
      `SELECT p.track_uri AS uri FROM plays p
       LEFT JOIN tracks t ON t.uri = p.track_uri
       WHERE p.user_id = ? AND p.track_uri LIKE 'spotify:track:%' AND t.uri IS NULL
       GROUP BY p.track_uri ORDER BY count(*) DESC LIMIT ?`,
    )
    .all(userId, ENRICH_TRACKS_PER_RUN)

  let enriched = 0
  for (let { uri } of pending) {
    try {
      upsertTrack(await client.track(idFromUri(uri)))
      enriched++
    } catch (error) {
      if (!(error instanceof SpotifyApiError && [400, 404].includes(error.status))) throw error
      // Gone from the catalog: cache what the export told us so we don't ask again.
      db.query(
        `INSERT OR IGNORE INTO tracks (uri, name, artist_name, album_name, enriched_at)
         SELECT track_uri, track_name, artist_name, album_name, ? FROM plays WHERE track_uri = ? LIMIT 1`,
      ).run(Date.now(), uri)
    }
  }
  return enriched
}

export async function syncAllUsers() {
  let results: SyncResult[] = []
  for (let user of listUsersWithTokens()) results.push(await syncUser(user.id))
  return results
}
