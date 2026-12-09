import { bumpDataVersion } from './cache.ts'
import { db } from './db.ts'

// Album art without the Web API. Spotify's public oEmbed endpoint (the one that powers link previews)
// takes a track URL and returns a thumbnail of its album cover. It needs no token and isn't part of
// the Dev Mode quota, so it can cover the whole history, while the quota-limited Web API lookups are
// left for ISRCs, album links and artist photos on the most-played tracks.

const OEMBED = 'https://open.spotify.com/oembed'
const BATCH = 200
/** ~4 requests a second: polite for an unauthenticated endpoint, and ~40k tracks in under 3 hours. */
const PACE_MS = 250
const BACKOFF_MS = 15 * 60_000

export interface ArtworkStatus {
  running: boolean
  done: number
  missing: number
  pausedUntil: number | null
  error?: string
}

let status: ArtworkStatus = { running: false, done: 0, missing: 0, pausedUntil: null }
let current: Promise<ArtworkStatus> | null = null

export function getArtworkStatus(): ArtworkStatus {
  return { ...status }
}

interface Pending {
  uri: string
  name: string
  artist: string
  album: string | null
}

/** Played tracks with no artwork that haven't been tried yet, most-played first, across all users. */
function pendingArtwork(limit: number) {
  return db
    .query<Pending, [number]>(
      `SELECT p.track_uri AS uri, max(p.track_name) AS name, max(p.artist_name) AS artist, max(p.album_name) AS album
       FROM plays p LEFT JOIN tracks t ON t.uri = p.track_uri
       WHERE p.track_uri LIKE 'spotify:track:%'
         AND (t.uri IS NULL OR (t.image_url IS NULL AND t.art_checked_at IS NULL AND t.enriched_at IS NULL))
       GROUP BY p.track_uri ORDER BY count(*) DESC LIMIT ?`,
    )
    .all(limit)
}

/** oEmbed returns the 300px cover; store the 64px rendition, the same size Web API lookups store. */
export function smallCover(thumbnailUrl: string) {
  let hash = thumbnailUrl.split('/').at(-1) ?? ''
  if (!/^[0-9a-f]{40}$/.test(hash)) return thumbnailUrl
  return `https://i.scdn.co/image/${hash.replace(/^ab67616d00001e02/, 'ab67616d00004851')}`
}

/** The 640px rendition of a Spotify album cover URL (any size), for full-screen views. */
export function largeCover(url: string | null): string | null {
  if (!url) return null
  let match = url.match(/^https:\/\/i\.scdn\.co\/image\/ab67616d0000(?:4851|1e02|b273)([0-9a-f]{24})$/)
  return match ? `https://i.scdn.co/image/ab67616d0000b273${match[1]}` : url
}

const saveArtwork = () =>
  db.query(
    `INSERT INTO tracks (uri, name, artist_name, album_name, image_url, art_checked_at)
     VALUES ($uri, $name, $artist, $album, $image, $now)
     ON CONFLICT (uri) DO UPDATE SET image_url = coalesce(tracks.image_url, excluded.image_url), art_checked_at = excluded.art_checked_at`,
  )

export class ArtworkPause extends Error {}

export async function fetchCover(uri: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  let id = uri.split(':').at(-1)
  let response = await fetchImpl(`${OEMBED}?url=${encodeURIComponent(`https://open.spotify.com/track/${id}`)}`, {
    headers: { accept: 'application/json', 'user-agent': 'spotify-insights (self-hosted listening dashboard)' },
    signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 404 || response.status === 400) return null
  if (response.status === 429) {
    let retryAfter = Number(response.headers.get('Retry-After') ?? '') || null
    throw new ArtworkPause(String(retryAfter ? retryAfter * 1000 : BACKOFF_MS))
  }
  if (!response.ok) throw new Error(`oEmbed ${response.status}`)
  let body = (await response.json()) as { thumbnail_url?: string }
  return body.thumbnail_url ? smallCover(body.thumbnail_url) : null
}

/** Fills in artwork for every played track. Single-flight; safe to call after every sync. */
export function fillArtwork(options: { fetch?: typeof fetch; paceMs?: number } = {}): Promise<ArtworkStatus> {
  if (current) return current
  if (status.pausedUntil && status.pausedUntil > Date.now()) return Promise.resolve(getArtworkStatus())
  current = run(options.fetch ?? fetch, options.paceMs ?? PACE_MS).finally(() => {
    current = null
  })
  return current
}

async function run(fetchImpl: typeof fetch, paceMs: number): Promise<ArtworkStatus> {
  status = { running: true, done: 0, missing: 0, pausedUntil: null }
  let save = saveArtwork()
  try {
    for (let batch = pendingArtwork(BATCH); batch.length; batch = pendingArtwork(BATCH)) {
      for (let track of batch) {
        let image = await fetchCover(track.uri, fetchImpl)
        save.run({ uri: track.uri, name: track.name, artist: track.artist, album: track.album, image, now: Date.now() })
        if (image) status.done++
        else status.missing++
        if (paceMs) await Bun.sleep(paceMs)
      }
      bumpDataVersion()
    }
  } catch (error) {
    if (error instanceof ArtworkPause) {
      status.pausedUntil = Date.now() + Number(error.message)
      console.warn(`[artwork] oEmbed rate limited; pausing until ${new Date(status.pausedUntil).toISOString()}`)
    } else {
      // Network blips and 5xx: stop for now; the next sync picks up where this left off.
      status.error = (error as Error).message
      console.warn(`[artwork] stopped: ${status.error}`)
    }
    bumpDataVersion()
  } finally {
    status.running = false
  }
  if (status.done || status.missing) console.log(`[artwork] +${status.done} covers (${status.missing} unavailable)`)
  return getArtworkStatus()
}
