import { createSpotifyClient, SpotifyApiError, SpotifyAuthError, SpotifyQuotaError, type SpotifyClient } from '../spotify/client.ts'
import { PLAYLIST_WRITE_SCOPE } from '../spotify/provider.ts'
import type { SpotifyTrack } from '../spotify/types.ts'
import { getUserTokens } from '../users.ts'
import type { PortableTrack } from './sources.ts'
import { DestinationError, type Destination, type DestinationSession } from './types.ts'

// "Create a playlist" writes to the signed-in user's own Spotify account. No extra connection is needed,
// only the playlist-modify-private scope, which accounts connected before this feature must grant.

export const SPOTIFY_DESTINATION_ID = 'spotify'

/** The job page shows a reconnect link when a failure message contains this. */
export const RECONNECT_SPOTIFY = 'Reconnect Spotify'

const PERMISSION_MESSAGE = `Spotify needs your permission to create playlists. ${RECONNECT_SPOTIFY} to grant it, then retry.`

const TRACK_URI = /^spotify:track:[A-Za-z0-9]+$/

const normalize = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** Plays from the basic export have no URI, so find the track by name, insisting the artist matches. */
function bestSearchResult(track: PortableTrack, results: SpotifyTrack[]) {
  let artists = track.artists.map(normalize).filter(Boolean)
  let title = normalize(track.name)
  let candidates = results.filter((result) =>
    result.artists.some((artist) => artists.some((wanted) => normalize(artist.name).includes(wanted))),
  )
  return candidates.find((result) => normalize(result.name) === title) ?? candidates[0] ?? null
}

/** Permission, session and quota problems affect every remaining track, so they stop the job. */
function translateError(error: unknown): unknown {
  if (error instanceof SpotifyAuthError) return new DestinationError(`Your Spotify session expired. ${RECONNECT_SPOTIFY} and retry.`, true)
  if (error instanceof SpotifyQuotaError) return new DestinationError(error.message, true)
  if (error instanceof SpotifyApiError && error.status === 403) return new DestinationError(PERMISSION_MESSAGE, true)
  if (error instanceof SpotifyApiError && error.status === 429) return new DestinationError(`${error.message}.`, true)
  return error
}

export function createSpotifySession(client: SpotifyClient): DestinationSession {
  return {
    async match(track) {
      if (track.spotifyUri && TRACK_URI.test(track.spotifyUri)) {
        return { id: track.spotifyUri, title: track.name, method: 'uri' }
      }
      try {
        let hit = bestSearchResult(track, await client.searchTracks(track.name, track.artists[0] ?? ''))
        return hit ? { id: hit.uri, title: `${hit.name} — ${hit.artists[0]?.name ?? ''}`, method: 'search' } : null
      } catch (error) {
        throw translateError(error)
      }
    },

    async createPlaylist(name, description) {
      try {
        let playlist = await client.createPlaylist(name, description)
        return { id: playlist.id, url: playlist.external_urls?.spotify ?? `https://open.spotify.com/playlist/${playlist.id}` }
      } catch (error) {
        throw translateError(error)
      }
    },

    async addTracks(playlistId, uris) {
      try {
        await client.addPlaylistItems(playlistId, uris)
      } catch (error) {
        throw translateError(error)
      }
    },
  }
}

export const spotifyDestination: Destination = {
  id: SPOTIFY_DESTINATION_ID,
  name: 'Spotify',
  notes: 'Creates a private playlist in your Spotify account.',
  connect: { kind: 'account' },
  async openSession(_accessToken, _meta, userId) {
    let tokens = await getUserTokens(userId)
    if (!tokens) throw new DestinationError(`You're not connected to Spotify. ${RECONNECT_SPOTIFY} and retry.`, true)
    // Fail before doing any work when the stored grant predates playlist creation.
    if (tokens.scope && !tokens.scope.includes(PLAYLIST_WRITE_SCOPE)) throw new DestinationError(PERMISSION_MESSAGE, true)
    return createSpotifySession(createSpotifyClient(userId))
  },
}
