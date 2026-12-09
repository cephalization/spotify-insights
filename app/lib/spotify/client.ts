import { refreshExternalAuth, type OAuthTokens } from 'remix/auth'

import { isExpired, OAuthTokenError } from '../oauth.ts'
import { clearUserTokens, getUserTokens, saveUserTokens } from '../users.ts'
import { userTimeZone } from '../timezone.ts'
import { activePause, bucketFor, pauseBucket } from './limits.ts'
import { spotifyProvider } from './provider.ts'
import type {
  CurrentlyPlaying,
  Paging,
  PlaybackState,
  PlaylistItem,
  RecentlyPlayedResponse,
  SavedTrack,
  SpotifyArtist,
  SpotifyPlaylist,
  SpotifyTrack,
  TimeRange,
} from './types.ts'

const API = 'https://api.spotify.com/v1'
const PLAYLIST_ITEMS_PER_REQUEST = 100

export class SpotifyAuthError extends Error {
  override name = 'SpotifyAuthError'
}

/** Dev Mode quotas are per developer account (July 2026); a 429 with this reason won't clear quickly. */
export class SpotifyQuotaError extends Error {
  override name = 'SpotifyQuotaError'
  constructor(
    public retryAfterSeconds: number | null,
    public until?: number,
    timeZone?: string,
  ) {
    super(
      until
        ? `Spotify's daily API limit for this app is used up; paused until ${new Date(until).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone })}.`
        : 'Spotify API quota exceeded for this developer account. Try again later.',
    )
  }
}

export class SpotifyApiError extends Error {
  override name = 'SpotifyApiError'
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export interface SpotifyClient {
  get<T>(path: string, params?: Record<string, string | number | undefined>): Promise<T>
  paginate<T>(path: string, params?: Record<string, string | number | undefined>, max?: number): Promise<T[]>
  me(): Promise<{ id: string; display_name: string | null }>
  recentlyPlayed(afterMs?: number | null): Promise<RecentlyPlayedResponse>
  /** What's playing right now, or null when nothing is. */
  currentlyPlaying(): Promise<CurrentlyPlaying | null>
  /** Like currentlyPlaying, plus the device, shuffle and repeat (needs user-read-playback-state). */
  playbackState(): Promise<PlaybackState | null>
  /** Player commands (Premium; need user-modify-playback-state and an active device). */
  play(options?: { uris?: string[]; positionMs?: number }): Promise<void>
  pause(): Promise<void>
  next(): Promise<void>
  previous(): Promise<void>
  seek(positionMs: number): Promise<void>
  addToQueue(uri: string): Promise<void>
  topTracks(range: TimeRange, limit?: number): Promise<SpotifyTrack[]>
  topArtists(range: TimeRange, limit?: number): Promise<SpotifyArtist[]>
  track(id: string): Promise<SpotifyTrack>
  artist(id: string): Promise<SpotifyArtist>
  playlist(id: string): Promise<SpotifyPlaylist>
  myPlaylists(): Promise<SpotifyPlaylist[]>
  playlistTracks(id: string): Promise<SpotifyTrack[]>
  savedTracks(max?: number): Promise<SpotifyTrack[]>
  /** Creates a private playlist in the user's account. */
  createPlaylist(name: string, description: string): Promise<{ id: string; external_urls?: { spotify?: string } }>
  /** Appends tracks, split into Spotify's limit of 100 per request. */
  addPlaylistItems(playlistId: string, uris: string[]): Promise<void>
  searchTracks(name: string, artist: string): Promise<SpotifyTrack[]>
}

// One refresh at a time per user, shared by every client in the process (sync, enrichment, transfers,
// page requests). Spotify may rotate refresh tokens, so parallel refreshes would invalidate each other.
const refreshes = new Map<string, Promise<OAuthTokens>>()

function refreshUserTokens(userId: string, stale: OAuthTokens): Promise<OAuthTokens> {
  let inFlight = refreshes.get(userId)
  if (inFlight) return inFlight

  let refresh = (async () => {
    // Another process (or an earlier refresh) may already have stored a fresher token.
    let latest = (await getUserTokens(userId)) ?? stale
    if (latest.accessToken !== stale.accessToken && !isExpired(latest)) return latest
    try {
      let tokens = (await refreshExternalAuth(spotifyProvider, latest)).tokens
      await saveUserTokens(userId, tokens)
      return tokens
    } catch (error) {
      // Only a definitively rejected grant disconnects the user. Network errors and 5xx are temporary.
      if (error instanceof OAuthTokenError && error.isRevoked) {
        clearUserTokens(userId)
        throw new SpotifyAuthError(`Spotify session expired: ${error.message}`)
      }
      throw new SpotifyApiError(error instanceof OAuthTokenError ? error.status : 0, `Couldn't refresh Spotify token: ${(error as Error).message}`)
    }
  })().finally(() => refreshes.delete(userId))

  refreshes.set(userId, refresh)
  return refresh
}

export function createSpotifyClient(userId: string, fetchImpl: typeof fetch = fetch): SpotifyClient {
  let tokensPromise: Promise<OAuthTokens | null> | undefined

  async function accessToken(forceRefresh = false): Promise<string> {
    tokensPromise ??= getUserTokens(userId)
    let tokens = await tokensPromise
    if (!tokens) throw new SpotifyAuthError('Not connected to Spotify. Log in again.')

    if (forceRefresh || isExpired(tokens)) {
      tokens = await refreshUserTokens(userId, tokens)
      tokensPromise = Promise.resolve(tokens)
    }
    return tokens.accessToken
  }

  async function request<T>(url: string, attempt = 0, body?: unknown, method?: 'PUT' | 'POST'): Promise<T> {
    // Don't spend requests on an endpoint Spotify has already said is over quota.
    let bucket = bucketFor(url)
    let paused = activePause(bucket)
    if (paused) throw new SpotifyQuotaError(Math.ceil((paused.until - Date.now()) / 1000), paused.until, userTimeZone(userId))

    let response = await fetchImpl(url, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        Authorization: `Bearer ${await accessToken(attempt > 0 && attempt < 2)}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

    if (response.status === 401 && attempt === 0) return request<T>(url, 1, body, method)

    if (response.status === 429) {
      let retryAfter = Number(response.headers.get('Retry-After') ?? '') || null
      let error = (await response.json().catch(() => null)) as { reason?: string; error?: { reason?: string; message?: string } } | null
      let reason = error?.reason ?? error?.error?.reason ?? null
      if (reason === 'QUOTA_EXCEEDED' || /quota/i.test(error?.error?.message ?? '')) {
        let pause = pauseBucket(bucket, retryAfter, 'QUOTA_EXCEEDED')
        throw new SpotifyQuotaError(retryAfter, pause.until, userTimeZone(userId))
      }
      // Ordinary rolling-window rate limit: wait it out once if the wait is short.
      if (attempt < 3 && retryAfter !== null && retryAfter <= 15) {
        await Bun.sleep(retryAfter * 1000)
        return request<T>(url, 2 + attempt, body, method)
      }
      // A long wait means a cap, not a burst: stop calling this endpoint until it's over.
      let pause = pauseBucket(bucket, retryAfter ?? 60, reason ?? 'rate limit')
      throw new SpotifyQuotaError(retryAfter, pause.until, userTimeZone(userId))
    }

    if (!response.ok) {
      let detail = await response.text()
      throw new SpotifyApiError(response.status, `Spotify ${response.status} for ${url}: ${detail}`)
    }
    // No Content (e.g. currently-playing with nothing playing).
    if (response.status === 204) return null as T
    // Player commands answer 200 with a plain-text id (not JSON) or nothing; their callers ignore it.
    if (!response.headers.get('content-type')?.includes('json')) {
      await response.body?.cancel()
      return null as T
    }
    return (await response.json()) as T
  }

  function buildUrl(path: string, params: Record<string, string | number | undefined> = {}) {
    let url = new URL(path.startsWith('http') ? path : `${API}${path}`)
    for (let [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
    return url.toString()
  }

  let client: SpotifyClient = {
    get: (path, params) => request(buildUrl(path, params)),

    async paginate<T>(path: string, params = {}, max = 10_000) {
      let results: T[] = []
      let next: string | null = buildUrl(path, { limit: 50, ...params })
      while (next && results.length < max) {
        let page: Paging<T> = await request<Paging<T>>(next)
        results.push(...page.items)
        next = page.next
      }
      return results.slice(0, max)
    },

    me: () => client.get('/me'),

    recentlyPlayed: (afterMs) =>
      client.get('/me/player/recently-played', { limit: 50, after: afterMs ?? undefined }),

    currentlyPlaying: () => client.get('/me/player/currently-playing', { additional_types: 'track' }),

    playbackState: () => client.get('/me/player', { additional_types: 'track' }),

    async play(options = {}) {
      let body = options.uris ? { uris: options.uris, position_ms: options.positionMs ?? 0 } : {}
      await request(buildUrl('/me/player/play'), 0, body, 'PUT')
    },
    async pause() {
      await request(buildUrl('/me/player/pause'), 0, {}, 'PUT')
    },
    async next() {
      await request(buildUrl('/me/player/next'), 0, {}, 'POST')
    },
    async previous() {
      await request(buildUrl('/me/player/previous'), 0, {}, 'POST')
    },
    async seek(positionMs) {
      await request(buildUrl('/me/player/seek', { position_ms: Math.max(0, Math.round(positionMs)) }), 0, {}, 'PUT')
    },
    async addToQueue(uri) {
      await request(buildUrl('/me/player/queue', { uri }), 0, {}, 'POST')
    },

    topTracks: async (range, limit = 50) =>
      (await client.get<Paging<SpotifyTrack>>('/me/top/tracks', { time_range: range, limit })).items,

    topArtists: async (range, limit = 50) =>
      (await client.get<Paging<SpotifyArtist>>('/me/top/artists', { time_range: range, limit })).items,

    // Batch endpoints (GET /tracks?ids=) were removed for Dev Mode apps in Feb 2026.
    track: (id) => client.get(`/tracks/${id}`),

    artist: (id) => client.get(`/artists/${id}`),

    playlist: (id) => client.get(`/playlists/${id}`, { fields: 'id,uri,name,images,owner(id,display_name)' }),

    myPlaylists: () => client.paginate<SpotifyPlaylist>('/me/playlists'),

    async playlistTracks(id) {
      let entries = await client.paginate<PlaylistItem>(`/playlists/${id}/items`)
      return entries
        .map((entry) => entry.item ?? entry.track)
        .filter((item): item is SpotifyTrack => item?.type === 'track' && !item.is_local)
    },

    createPlaylist: (name, description) => request(buildUrl('/me/playlists'), 0, { name, description, public: false }),

    async addPlaylistItems(playlistId, uris) {
      for (let index = 0; index < uris.length; index += PLAYLIST_ITEMS_PER_REQUEST) {
        await request(buildUrl(`/playlists/${playlistId}/items`), 0, { uris: uris.slice(index, index + PLAYLIST_ITEMS_PER_REQUEST) })
      }
    },

    async searchTracks(name, artist) {
      let clean = (value: string) => value.replaceAll('"', '')
      let q = artist ? `track:"${clean(name)}" artist:"${clean(artist)}"` : clean(name)
      let result = await client.get<{ tracks?: Paging<SpotifyTrack> }>('/search', { q, type: 'track', limit: 10 })
      return result.tracks?.items ?? []
    },

    async savedTracks(max) {
      let saved = await client.paginate<SavedTrack>('/me/tracks', {}, max)
      return saved.map((entry) => entry.track).filter((track) => track && !track.is_local)
    },
  }

  return client
}

export function pickImage(images: { url: string; width: number | null }[] | null | undefined, target = 300) {
  if (!images?.length) return null
  let sorted = [...images].sort((a, b) => (a.width ?? 0) - (b.width ?? 0))
  return (sorted.find((image) => (image.width ?? 0) >= target) ?? sorted.at(-1))!.url
}

export function idFromUri(uri: string) {
  return uri.split(':').at(-1)!
}
