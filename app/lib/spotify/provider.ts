import { createOAuthProvider } from 'remix/auth'

import { env, spotifyRedirectUri } from '../../env.ts'
import { createCodeChallenge, getCallbackCode, requestTokens } from '../oauth.ts'
import type { SpotifyUser } from './types.ts'

const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize'
const TOKEN_URL = 'https://accounts.spotify.com/api/token'

export const PLAYLIST_WRITE_SCOPE = 'playlist-modify-private'

/** The live now-playing badge. Accounts connected before it existed are asked to reconnect. */
export const NOW_PLAYING_SCOPE = 'user-read-currently-playing'

/** Playback state with the device name, and player controls / add to queue. */
export const PLAYBACK_STATE_SCOPE = 'user-read-playback-state'
export const PLAYBACK_CONTROL_SCOPE = 'user-modify-playback-state'

export const SPOTIFY_SCOPES = [
  'user-read-recently-played',
  NOW_PLAYING_SCOPE,
  PLAYBACK_STATE_SCOPE,
  PLAYBACK_CONTROL_SCOPE,
  'user-top-read',
  'user-library-read',
  'playlist-read-private',
  'playlist-read-collaborative',
  PLAYLIST_WRITE_SCOPE,
]

export { spotifyRedirectUri }

// Empty until configured; the login route refuses to start without credentials.
const credentials = env.spotify ?? { clientId: '', clientSecret: '' }

const tokenEndpoint = {
  tokenEndpoint: TOKEN_URL,
  clientId: credentials.clientId,
  clientSecret: credentials.clientSecret,
}

/**
 * Spotify isn't one of Remix's built-in providers, so this plugs Spotify's authorization-code + PKCE
 * flow into `createOAuthProvider()`. Remix handles state, the PKCE verifier, and the session
 * transaction; this module only knows Spotify's endpoints.
 */
export const spotifyProvider = createOAuthProvider<SpotifyUser, 'spotify'>('spotify', {
  async createAuthorizationURL(transaction) {
    let url = new URL(AUTHORIZE_URL)
    url.search = new URLSearchParams({
      client_id: credentials.clientId,
      response_type: 'code',
      redirect_uri: spotifyRedirectUri,
      scope: SPOTIFY_SCOPES.join(' '),
      state: transaction.state,
      code_challenge_method: 'S256',
      code_challenge: await createCodeChallenge(transaction.codeVerifier),
    }).toString()
    return url
  },

  async handleCallback(context, transaction) {
    let tokens = await requestTokens(tokenEndpoint, {
      grant_type: 'authorization_code',
      code: getCallbackCode(context.url),
      redirect_uri: spotifyRedirectUri,
      code_verifier: transaction.codeVerifier,
    })

    let response = await fetch('https://api.spotify.com/v1/me', {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    })
    if (!response.ok) {
      throw new Error(`Failed to load Spotify profile (${response.status}): ${await response.text()}`)
    }
    let profile = (await response.json()) as SpotifyUser

    return {
      provider: 'spotify',
      account: { provider: 'spotify', providerAccountId: profile.id },
      profile,
      tokens,
    }
  },

  async refreshTokens(tokens) {
    if (!tokens.refreshToken) throw new Error('No Spotify refresh token stored; log in again.')
    let refreshed = await requestTokens(tokenEndpoint, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refreshToken,
    })
    // Spotify only sometimes rotates the refresh token.
    return { ...refreshed, refreshToken: refreshed.refreshToken ?? tokens.refreshToken }
  },
})
