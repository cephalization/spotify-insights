import { createGoogleAuthProvider } from 'remix/auth'

import { env } from '../../env.ts'
import { DestinationError, type Destination, type DestinationSession } from './types.ts'

// YouTube Music has no public API of its own; playlists created through the YouTube Data API v3 show up
// in YouTube Music. Matching is search-only (no ISRC lookup), and the default daily quota is 10,000
// units: a search costs 100 and each playlist insert 50, so expect roughly 60 tracks per day.

const API = 'https://www.googleapis.com/youtube/v3'

export function createYouTubeDestination(credentials: { clientId: string; clientSecret: string }): Destination {
  let provider = createGoogleAuthProvider({
    ...credentials,
    redirectUri: new URL('/connect/youtube/callback', env.appOrigin),
    scopes: ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/youtube'],
    authorizationParams: { access_type: 'offline', prompt: 'consent' },
  })

  return {
    id: 'youtube',
    name: 'YouTube Music',
    notes: 'Search-based matching. YouTube API quota allows roughly 60 tracks per day.',
    connect: {
      kind: 'oauth',
      provider,
      describeAccount(result) {
        let profile = result.profile as { name?: string; email?: string }
        return { accountName: profile.name ?? profile.email ?? null, meta: {} }
      },
    },
    openSession(accessToken) {
      return createYouTubeSession(accessToken)
    },
  }
}

async function youtubeFetch<T>(accessToken: string, path: string, init: RequestInit = {}): Promise<T> {
  let response = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', ...init.headers },
  })
  if (!response.ok) {
    let body = (await response.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[] } } | null
    let reason = body?.error?.errors?.[0]?.reason
    if (reason === 'quotaExceeded') {
      throw new DestinationError('YouTube Data API daily quota exhausted. Resume tomorrow.', true)
    }
    if (response.status === 401) throw new DestinationError('YouTube session expired; reconnect YouTube.', true)
    throw new DestinationError(`YouTube ${response.status}: ${body?.error?.message ?? response.statusText}`)
  }
  return (await response.json()) as T
}

export function createYouTubeSession(accessToken: string): DestinationSession {
  return {
    async match(track) {
      let params = new URLSearchParams({
        part: 'snippet',
        type: 'video',
        videoCategoryId: '10', // Music
        maxResults: '1',
        q: `${track.artists.join(' ')} ${track.name}`,
      })
      let result = await youtubeFetch<{ items: { id: { videoId: string }; snippet: { title: string } }[] }>(
        accessToken,
        `/search?${params}`,
      )
      let hit = result.items[0]
      return hit ? { id: hit.id.videoId, title: hit.snippet.title, method: 'search' } : null
    },

    async createPlaylist(name, description) {
      let playlist = await youtubeFetch<{ id: string }>(accessToken, '/playlists?part=snippet,status', {
        method: 'POST',
        body: JSON.stringify({ snippet: { title: name, description }, status: { privacyStatus: 'private' } }),
      })
      return { id: playlist.id, url: `https://music.youtube.com/playlist?list=${playlist.id}` }
    },

    async addTracks(playlistId, videoIds) {
      // playlistItems.insert takes one video per call.
      for (let videoId of videoIds) {
        await youtubeFetch(accessToken, '/playlistItems?part=snippet', {
          method: 'POST',
          body: JSON.stringify({ snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } } }),
        })
      }
    },
  }
}
