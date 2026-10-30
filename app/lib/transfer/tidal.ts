import { createOAuthProvider } from 'remix/auth'

import { env } from '../../env.ts'
import { createCodeChallenge, getCallbackCode, requestTokens } from '../oauth.ts'
import { DestinationError, type Destination, type DestinationSession } from './types.ts'

// TIDAL's public API (openapi.tidal.com/v2) is JSON:API with OAuth 2.1 + PKCE. Tracks can be looked up
// directly by ISRC, which makes it the cleanest destination for a Spotify migration.

const API = 'https://openapi.tidal.com/v2'
const SCOPES = ['user.read', 'playlists.read', 'playlists.write', 'search.read']
const BATCH = 20

interface TidalUser {
  id: string
  username: string | null
  country: string | null
}

export function createTidalDestination(credentials: { clientId: string; clientSecret: string }): Destination {
  let redirectUri = new URL('/connect/tidal/callback', env.appOrigin).toString()
  let tokenEndpoint = { tokenEndpoint: 'https://auth.tidal.com/v1/oauth2/token', ...credentials }

  let provider = createOAuthProvider<TidalUser, 'tidal'>('tidal', {
    async createAuthorizationURL(transaction) {
      let url = new URL('https://login.tidal.com/authorize')
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: credentials.clientId,
        redirect_uri: redirectUri,
        scope: SCOPES.join(' '),
        state: transaction.state,
        code_challenge_method: 'S256',
        code_challenge: await createCodeChallenge(transaction.codeVerifier),
      }).toString()
      return url
    },
    async handleCallback(context, transaction) {
      let tokens = await requestTokens(tokenEndpoint, {
        grant_type: 'authorization_code',
        client_id: credentials.clientId,
        code: getCallbackCode(context.url),
        redirect_uri: redirectUri,
        code_verifier: transaction.codeVerifier,
      })
      let body = await tidalFetch<{ data: { id: string; attributes?: { username?: string; country?: string } } }>(
        tokens.accessToken,
        '/users/me',
      )
      let profile = {
        id: body.data.id,
        username: body.data.attributes?.username ?? null,
        country: body.data.attributes?.country ?? null,
      }
      return { provider: 'tidal', account: { provider: 'tidal', providerAccountId: profile.id }, profile, tokens }
    },
    async refreshTokens(tokens) {
      if (!tokens.refreshToken) throw new Error('No TIDAL refresh token; reconnect TIDAL.')
      return requestTokens(tokenEndpoint, {
        grant_type: 'refresh_token',
        client_id: credentials.clientId,
        refresh_token: tokens.refreshToken,
      })
    },
  })

  return {
    id: 'tidal',
    name: 'TIDAL',
    notes: 'Matches by ISRC first, then falls back to search. Creates an unlisted playlist.',
    connect: {
      kind: 'oauth',
      provider,
      describeAccount(result) {
        let profile = result.profile as TidalUser
        return { accountName: profile.username, meta: { countryCode: profile.country ?? 'US' } }
      },
    },
    openSession(accessToken, meta) {
      return createTidalSession(accessToken, meta.countryCode ?? 'US')
    },
  }
}

async function tidalFetch<T>(accessToken: string, path: string, init: RequestInit = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let response = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        Accept: 'application/vnd.api+json',
        'Content-Type': 'application/vnd.api+json',
        Authorization: `Bearer ${accessToken}`,
        ...init.headers,
      },
    })
    if (response.status === 429 && attempt < 4) {
      await Bun.sleep((Number(response.headers.get('Retry-After')) || 2 ** attempt) * 1000)
      continue
    }
    if (response.status === 401) throw new DestinationError('TIDAL session expired; reconnect TIDAL.', true)
    if (!response.ok) throw new DestinationError(`TIDAL ${response.status} ${path}: ${await response.text()}`)
    return (response.status === 204 ? undefined : await response.json()) as T
  }
}

interface JsonApiTrack {
  id: string
  type: 'tracks'
  attributes?: { title?: string; isrc?: string }
}

export function createTidalSession(accessToken: string, countryCode: string): DestinationSession {
  return {
    async match(track) {
      if (track.isrc) {
        let byIsrc = await tidalFetch<{ data: JsonApiTrack[] }>(
          accessToken,
          `/tracks?countryCode=${countryCode}&filter[isrc]=${encodeURIComponent(track.isrc)}`,
        )
        let hit = byIsrc.data[0]
        if (hit) return { id: hit.id, title: hit.attributes?.title ?? track.name, method: 'isrc' }
      }

      let query = `${track.artists[0] ?? ''} ${track.name}`.trim()
      let search = await tidalFetch<{ data: JsonApiTrack[]; included?: JsonApiTrack[] }>(
        accessToken,
        `/searchResults/${encodeURIComponent(query)}/relationships/tracks?countryCode=${countryCode}&include=tracks`,
      )
      let hit = search.data[0]
      if (!hit) return null
      let detail = search.included?.find((item) => item.id === hit.id)
      return { id: hit.id, title: detail?.attributes?.title ?? query, method: 'search' }
    },

    async createPlaylist(name, description) {
      let body = await tidalFetch<{ data: { id: string } }>(accessToken, `/playlists?countryCode=${countryCode}`, {
        method: 'POST',
        body: JSON.stringify({
          data: { type: 'playlists', attributes: { name, description, accessType: 'UNLISTED' } },
        }),
      })
      return { id: body.data.id, url: `https://tidal.com/playlist/${body.data.id}` }
    },

    async addTracks(playlistId, trackIds) {
      for (let index = 0; index < trackIds.length; index += BATCH) {
        await tidalFetch(accessToken, `/playlists/${playlistId}/relationships/items?countryCode=${countryCode}`, {
          method: 'POST',
          body: JSON.stringify({
            data: trackIds.slice(index, index + BATCH).map((id) => ({ type: 'tracks', id })),
          }),
        })
      }
    },
  }
}
