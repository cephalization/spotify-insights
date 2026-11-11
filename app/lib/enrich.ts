import { bumpDataVersion } from './cache.ts'
import { upsertArtist, upsertTrack } from './catalog.ts'
import { db } from './db.ts'
import {
  createSpotifyClient,
  idFromUri,
  SpotifyApiError,
  SpotifyAuthError,
  SpotifyQuotaError,
  type SpotifyClient,
} from './spotify/client.ts'

// Plays from the privacy export carry names and URIs but no artwork, ISRCs, or artist IDs. Enrichment
// fills those in for what you actually look at, starting with the most-played tracks and artists, one
// request at a time (Dev Mode has no batch endpoints) and paced to stay well inside the quota.

export interface EnrichBudget {
  tracks: number
  artists: number
  /** Delay between requests. */
  paceMs?: number
}

interface Progress {
  done: number
  total: number
}

export interface EnrichStatus {
  running: boolean
  phase: 'tracks' | 'artists' | 'idle'
  tracks: Progress
  artists: Progress
  error?: string
  finishedAt?: number
}

const statuses = new Map<string, EnrichStatus>()
const running = new Map<string, Promise<EnrichStatus>>()

export function getEnrichStatus(userId: string): EnrichStatus {
  return statuses.get(userId) ?? { running: false, phase: 'idle', tracks: { done: 0, total: 0 }, artists: { done: 0, total: 0 } }
}

// Distinct track/artist counts scan every play, so they're cached until a new play arrives. Progress
// counts come from the small tracks/artists tables and stay cheap enough to poll.
const playCounts = new Map<string, { maxId: number; tracks: number; artists: number }>()

export function getMetadataCoverage(userId: string) {
  let { maxId } = db.query<{ maxId: number | null }, []>('SELECT max(id) AS maxId FROM plays').get()! as { maxId: number }
  let counts = playCounts.get(userId)
  if (counts?.maxId !== maxId) {
    let row = db
      .query<{ tracks: number; artists: number }, [string]>(
        `SELECT count(DISTINCT track_uri) FILTER (WHERE track_uri LIKE 'spotify:track:%') AS tracks,
                count(DISTINCT artist_name) AS artists
         FROM plays WHERE user_id = ?`,
      )
      .get(userId)!
    counts = { maxId, ...row }
    playCounts.set(userId, counts)
  }
  // Per-user counts via index lookups (plays_user_track / plays_user_artist) from the small catalog tables.
  let { withMetadata } = db
    .query<{ withMetadata: number }, [string]>(
      `SELECT count(*) AS withMetadata FROM tracks t
       WHERE (t.image_url IS NOT NULL OR t.art_checked_at IS NOT NULL OR t.enriched_at IS NOT NULL) AND EXISTS (SELECT 1 FROM plays p WHERE p.user_id = ? AND p.track_uri = t.uri)`,
    )
    .get(userId)!
  let { withImages } = db
    .query<{ withImages: number }, [string]>(
      `SELECT count(*) AS withImages FROM artists a
       WHERE a.image_url IS NOT NULL AND EXISTS (SELECT 1 FROM plays p WHERE p.user_id = ? AND p.artist_name = a.name)`,
    )
    .get(userId)!
  return {
    tracks: counts.tracks,
    withMetadata: Math.min(withMetadata, counts.tracks),
    artists: counts.artists,
    withImages: Math.min(withImages, counts.artists),
  }
}

function pendingTracks(userId: string, limit: number) {
  return db
    .query<{ uri: string }, [string, number]>(
      `SELECT p.track_uri AS uri FROM plays p
       LEFT JOIN tracks t ON t.uri = p.track_uri
       WHERE p.user_id = ? AND p.track_uri LIKE 'spotify:track:%' AND (t.uri IS NULL OR t.enriched_at IS NULL)
       GROUP BY p.track_uri ORDER BY count(*) DESC LIMIT ?`,
    )
    .all(userId, limit)
    .map((row) => row.uri)
}

function pendingArtists(userId: string, limit: number) {
  return db
    .query<{ uri: string }, [string, number]>(
      `SELECT t.artist_uri AS uri FROM plays p
       JOIN tracks t ON t.uri = p.track_uri
       LEFT JOIN artists a ON a.uri = t.artist_uri
       WHERE p.user_id = ? AND t.artist_uri IS NOT NULL AND a.uri IS NULL
       GROUP BY t.artist_uri ORDER BY count(*) DESC LIMIT ?`,
    )
    .all(userId, limit)
    .map((row) => row.uri)
}

/** Enriches the most-played tracks, then artists. Concurrent calls for a user share one run. */
export function isEnriching(userId: string) {
  return running.has(userId)
}

export function enrichLibrary(userId: string, budget: EnrichBudget, client?: SpotifyClient): Promise<EnrichStatus> {
  let existing = running.get(userId)
  if (existing) return existing
  let run = runEnrichment(userId, budget, client ?? createSpotifyClient(userId)).finally(() => running.delete(userId))
  running.set(userId, run)
  return run
}

async function runEnrichment(userId: string, budget: EnrichBudget, client: SpotifyClient): Promise<EnrichStatus> {
  let status: EnrichStatus = { running: true, phase: 'tracks', tracks: { done: 0, total: 0 }, artists: { done: 0, total: 0 } }
  statuses.set(userId, status)
  let pace = () => (budget.paceMs ? Bun.sleep(budget.paceMs) : Promise.resolve())

  try {
    let tracks = pendingTracks(userId, budget.tracks)
    status.tracks.total = tracks.length
    for (let uri of tracks) {
      try {
        upsertTrack(await client.track(idFromUri(uri)))
      } catch (error) {
        if (!(error instanceof SpotifyApiError && [400, 404].includes(error.status))) throw error
        // Gone from the catalog: cache what the export told us so we don't ask again.
        db.query(
          `INSERT INTO tracks (uri, name, artist_name, album_name, enriched_at)
           SELECT track_uri, track_name, artist_name, album_name, ?1 FROM plays WHERE user_id = ?3 AND track_uri = ?2 LIMIT 1
           ON CONFLICT (uri) DO UPDATE SET enriched_at = ?1`,
        ).run(Date.now(), uri, userId)
        bumpDataVersion()
      }
      status.tracks.done++
      await pace()
    }

    // Artist pass runs after tracks, since artist IDs come from the enriched track metadata.
    let artists = pendingArtists(userId, budget.artists)
    status.phase = 'artists'
    status.artists.total = artists.length
    for (let uri of artists) {
      try {
        upsertArtist(await client.artist(idFromUri(uri)))
      } catch (error) {
        if (!(error instanceof SpotifyApiError && [400, 404].includes(error.status))) throw error
      }
      status.artists.done++
      await pace()
    }
  } catch (error) {
    if (error instanceof SpotifyQuotaError || error instanceof SpotifyAuthError || error instanceof SpotifyApiError) {
      status.error = error.message
    } else {
      status.error = String(error)
      console.error('Enrichment failed', error)
    }
  } finally {
    status.running = false
    status.phase = 'idle'
    status.finishedAt = Date.now()
  }
  return status
}
