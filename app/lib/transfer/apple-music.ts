import { env } from '../../env.ts'
import type { PortableTrack } from './sources.ts'
import { DestinationError, type Destination, type DestinationSession, type MatchResult } from './types.ts'

// Apple Music API (api.music.apple.com). Every request needs two tokens:
//  - a developer token: an ES256 JWT this server signs with your MusicKit private key (.p8)
//  - a Music User Token: obtained in the browser by MusicKit JS when you authorize, posted to the server
// Catalog songs can be looked up by ISRC, so most matches are exact.

const API = 'https://api.music.apple.com/v1'
const BATCH = 50
const DEVELOPER_TOKEN_TTL_S = 60 * 60 * 24 * 90 // Apple allows up to ~6 months
const RENEW_BEFORE_S = 60 * 60 * 24

export interface AppleMusicCredentials {
  teamId: string
  keyId: string
  /** PEM contents of the MusicKit .p8 key. */
  privateKey: () => Promise<string>
  /** Origins allowed to use the developer token in a browser (Apple's `origin` claim). */
  origins?: string[]
}

// ── Developer token ─────────────────────────────────────────────────────────────────────────────

const base64url = (bytes: Uint8Array) => bytes.toBase64({ alphabet: 'base64url', omitPadding: true })
const encodeJson = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)))

export async function importP8(pem: string): Promise<CryptoKey> {
  let body = pem
    .replace(/\\n/g, '\n')
    .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '')
  return crypto.subtle.importKey('pkcs8', Uint8Array.fromBase64(body), { name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
  ])
}

/** Signs an ES256 JWT. WebCrypto's ECDSA output is already the raw r||s form JWS expects. */
export async function signDeveloperToken(
  credentials: Pick<AppleMusicCredentials, 'teamId' | 'keyId' | 'origins'>,
  key: CryptoKey,
  now = Math.floor(Date.now() / 1000),
): Promise<{ token: string; expiresAt: number }> {
  let expiresAt = now + DEVELOPER_TOKEN_TTL_S
  let header = encodeJson({ alg: 'ES256', kid: credentials.keyId, typ: 'JWT' })
  let payload = encodeJson({
    iss: credentials.teamId,
    iat: now,
    exp: expiresAt,
    ...(credentials.origins?.length ? { origin: credentials.origins } : {}),
  })
  let signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(`${header}.${payload}`),
  )
  return { token: `${header}.${payload}.${base64url(new Uint8Array(signature))}`, expiresAt }
}

// ── API client ──────────────────────────────────────────────────────────────────────────────────

interface AppleSong {
  id: string
  type: 'songs'
  attributes?: {
    name: string
    artistName: string
    albumName?: string
    durationInMillis?: number
    isrc?: string
  }
}

type AppleFetch = <T>(path: string, init?: RequestInit) => Promise<T>

function createAppleFetch(developerToken: string, userToken: string): AppleFetch {
  return async function appleFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      let response = await fetch(`${API}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${developerToken}`,
          'Music-User-Token': userToken,
          'Content-Type': 'application/json',
          ...init.headers,
        },
      })
      if (response.status === 429 && attempt < 4) {
        await Bun.sleep((Number(response.headers.get('Retry-After')) || 2 ** attempt) * 1000)
        continue
      }
      if (response.status === 401 || response.status === 403) {
        throw new DestinationError(
          'Apple Music rejected the request. Your Music User Token may have expired or been revoked; reconnect Apple Music.',
          true,
        )
      }
      if (!response.ok) {
        throw new DestinationError(`Apple Music ${response.status} ${path}: ${await response.text()}`)
      }
      if (response.status === 204 || response.headers.get('Content-Length') === '0') return undefined as T
      return (await response.json()) as T
    }
  }
}

const normalize = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/\s*[([].*?(remaster|version|edit|feat\.?|with ).*?[)\]]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** Among catalog candidates, prefer the same title and the closest duration. */
export function pickBestSong(track: PortableTrack, candidates: AppleSong[], requireArtist: boolean): AppleSong | null {
  let wantedTitle = normalize(track.name)
  let wantedArtist = normalize(track.artists[0] ?? '')
  let scored = candidates
    .filter((song) => song.attributes)
    .map((song) => {
      let attributes = song.attributes!
      let artistMatches = wantedArtist !== '' && normalize(attributes.artistName).includes(wantedArtist)
      let titleMatches = normalize(attributes.name) === wantedTitle
      let durationGap =
        track.durationMs && attributes.durationInMillis ? Math.abs(track.durationMs - attributes.durationInMillis) : 0
      return { song, artistMatches, score: (titleMatches ? 0 : 60_000) + (artistMatches ? 0 : 60_000) + durationGap }
    })
    .filter((entry) => !requireArtist || entry.artistMatches)
    .sort((a, b) => a.score - b.score)
  return scored[0]?.song ?? null
}

export function createAppleMusicSession(developerToken: string, userToken: string, storefront: string): DestinationSession {
  let appleFetch = createAppleFetch(developerToken, userToken)

  return {
    async match(track): Promise<MatchResult | null> {
      if (track.isrc) {
        let byIsrc = await appleFetch<{ data: AppleSong[] }>(
          `/catalog/${storefront}/songs?filter[isrc]=${encodeURIComponent(track.isrc)}`,
        )
        // One ISRC can map to several catalog entries (single, album, compilation); all are the same recording.
        let song = pickBestSong(track, byIsrc.data, false)
        if (song) return { id: song.id, title: describe(song), method: 'isrc' }
      }

      let term = `${track.artists[0] ?? ''} ${track.name}`.trim()
      let search = await appleFetch<{ results: { songs?: { data: AppleSong[] } } }>(
        `/catalog/${storefront}/search?types=songs&limit=10&term=${encodeURIComponent(term)}`,
      )
      // Without an ISRC, insist on the artist matching to avoid confident-but-wrong covers.
      let song = pickBestSong(track, search.results.songs?.data ?? [], true)
      return song ? { id: song.id, title: describe(song), method: 'search' } : null
    },

    async createPlaylist(name, description) {
      let created = await appleFetch<{ data: { id: string }[] }>('/me/library/playlists', {
        method: 'POST',
        body: JSON.stringify({ attributes: { name, description } }),
      })
      let id = created.data[0]?.id
      if (!id) throw new DestinationError('Apple Music did not return the new playlist id', true)
      return { id, url: `https://music.apple.com/library/playlist/${id}` }
    },

    async addTracks(playlistId, songIds) {
      for (let index = 0; index < songIds.length; index += BATCH) {
        await appleFetch(`/me/library/playlists/${playlistId}/tracks`, {
          method: 'POST',
          body: JSON.stringify({ data: songIds.slice(index, index + BATCH).map((id) => ({ id, type: 'songs' })) }),
        })
      }
    },
  }
}

function describe(song: AppleSong) {
  let attributes = song.attributes
  return attributes ? `${attributes.name} — ${attributes.artistName}` : song.id
}

// ── Destination ─────────────────────────────────────────────────────────────────────────────────

export function createAppleMusicDestination(credentials: AppleMusicCredentials): Destination {
  let cached: { token: string; expiresAt: number } | undefined
  let keyPromise: Promise<CryptoKey> | undefined

  async function developerToken() {
    let now = Math.floor(Date.now() / 1000)
    if (!cached || cached.expiresAt - RENEW_BEFORE_S < now) {
      keyPromise ??= credentials.privateKey().then(importP8)
      cached = await signDeveloperToken(credentials, await keyPromise, now)
    }
    return cached.token
  }

  return {
    id: 'apple',
    name: 'Apple Music',
    notes: 'Matches by ISRC first, then searches by artist and title. Creates a playlist in your library.',
    connect: {
      kind: 'musickit',
      developerToken,
      async verifyUserToken(userToken) {
        let appleFetch = createAppleFetch(await developerToken(), userToken)
        let storefront = await appleFetch<{ data: { id: string; attributes?: { name?: string } }[] }>('/me/storefront')
        let entry = storefront.data[0]
        if (!entry) throw new Error('Apple Music returned no storefront for this account (is the subscription active?)')
        return {
          accountName: `Apple Music · ${entry.attributes?.name ?? entry.id.toUpperCase()}`,
          meta: { storefront: entry.id },
        }
      },
    },
    async openSession(userToken, meta) {
      return createAppleMusicSession(await developerToken(), userToken, meta.storefront ?? 'us')
    },
  }
}

export function appleMusicCredentialsFromEnv(): AppleMusicCredentials | undefined {
  let config = env.appleMusic
  if (!config) return undefined
  return {
    teamId: config.teamId,
    keyId: config.keyId,
    origins: [env.appOrigin],
    privateKey: async () => config.privateKey ?? (await Bun.file(config.privateKeyPath!).text()),
  }
}
