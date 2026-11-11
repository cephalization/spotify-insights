import { getTrackIsrc, upsertTrack } from '../catalog.ts'
import { resolveRange } from '../range.ts'
import { userTimeZone } from '../timezone.ts'
import { createSpotifyClient, idFromUri, SpotifyApiError, type SpotifyClient } from '../spotify/client.ts'
import type { SpotifyTrack } from '../spotify/types.ts'
import { getTopTracks } from '../stats.ts'
import { getCoverage } from '../plays.ts'
import { getForgottenFavorites } from '../rediscover.ts'

// A transfer source is anything that resolves to an ordered list of tracks.

export type TransferSource =
  | { kind: 'liked' }
  | { kind: 'playlist'; id: string; name: string }
  | { kind: 'top'; range: string; from?: string; to?: string; limit: number; title?: string }
  | { kind: 'forgotten'; limit: number }

export interface PortableTrack {
  name: string
  artists: string[]
  album: string | null
  isrc: string | null
  durationMs: number | null
  spotifyUri: string | null
}

export function encodeSource(source: TransferSource): string {
  return new URLSearchParams(
    Object.entries(source).map(([key, value]) => [key, String(value)] as [string, string]),
  ).toString()
}

export function decodeSource(value: string): TransferSource | null {
  let params = new URLSearchParams(value)
  switch (params.get('kind')) {
    case 'liked':
      return { kind: 'liked' }
    case 'playlist': {
      let id = params.get('id')
      return id ? { kind: 'playlist', id, name: params.get('name') ?? 'Playlist' } : null
    }
    case 'top':
      return {
        kind: 'top',
        range: params.get('range') ?? '4w',
        from: params.get('from') ?? undefined,
        to: params.get('to') ?? undefined,
        limit: Math.min(Math.max(Number(params.get('limit')) || 50, 1), 500),
        title: params.get('title') ?? undefined,
      }
    case 'forgotten':
      return { kind: 'forgotten', limit: Math.min(Math.max(Number(params.get('limit')) || 50, 1), 200) }
    default:
      return null
  }
}

export function describeSource(source: TransferSource, userId?: string): string {
  switch (source.kind) {
    case 'liked':
      return 'Liked Songs'
    case 'playlist':
      return source.name
    case 'top': {
      if (source.title) return source.title
      let label = userId
        ? resolveRange(rangeSearch(source), getCoverage(userId), { timeZone: userTimeZone(userId) }).label
        : source.range
      return `Top ${source.limit} tracks · ${label}`
    }
    case 'forgotten':
      return 'Forgotten Favorites'
  }
}

function rangeSearch(source: Extract<TransferSource, { kind: 'top' }>) {
  let params = new URLSearchParams({ range: source.range })
  if (source.from) params.set('from', source.from)
  if (source.to) params.set('to', source.to)
  return params
}

function fromSpotify(track: SpotifyTrack): PortableTrack {
  return {
    name: track.name,
    artists: track.artists.map((artist) => artist.name),
    album: track.album?.name ?? null,
    isrc: track.external_ids?.isrc ?? null,
    durationMs: track.duration_ms,
    spotifyUri: track.uri,
  }
}

export async function loadSourceTracks(
  userId: string,
  source: TransferSource,
  client: SpotifyClient = createSpotifyClient(userId),
): Promise<PortableTrack[]> {
  switch (source.kind) {
    case 'liked': {
      let tracks = await client.savedTracks()
      tracks.forEach(upsertTrack)
      return tracks.map(fromSpotify)
    }
    case 'playlist': {
      // Since Feb 2026, Dev Mode apps can only read items of playlists the user owns or collaborates on.
      let tracks = await client.playlistTracks(source.id)
      tracks.forEach(upsertTrack)
      return tracks.map(fromSpotify)
    }
    case 'top': {
      let range = resolveRange(rangeSearch(source), getCoverage(userId), { timeZone: userTimeZone(userId) })
      return getTopTracks(userId, range, 'plays', source.limit).map((item) => ({
        name: item.name,
        artists: item.subtitle ? item.subtitle.split(', ') : [],
        album: null,
        isrc: item.uri ? getTrackIsrc(item.uri) : null,
        durationMs: null,
        spotifyUri: item.uri,
      }))
    }
    case 'forgotten':
      return getForgottenFavorites(userId, { limit: source.limit }).map((item) => ({
        name: item.name,
        artists: [item.artist],
        album: null,
        isrc: item.uri ? getTrackIsrc(item.uri) : null,
        durationMs: null,
        spotifyUri: item.uri,
      }))
  }
}

/**
 * ISRCs are the cross-service key. Tracks that came from the privacy export don't have one yet, so
 * look them up one at a time (batch lookups are gone in Dev Mode) and cache the result.
 */
export async function ensureIsrc(track: PortableTrack, client: SpotifyClient): Promise<PortableTrack> {
  if (track.isrc || !track.spotifyUri?.startsWith('spotify:track:')) return track
  let cached = getTrackIsrc(track.spotifyUri)
  if (cached) return { ...track, isrc: cached }
  try {
    let full = await client.track(idFromUri(track.spotifyUri))
    upsertTrack(full)
    return { ...fromSpotify(full) }
  } catch (error) {
    if (error instanceof SpotifyApiError && error.status === 404) return track
    throw error
  }
}
