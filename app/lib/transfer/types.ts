import type { OAuthProvider, OAuthResult, OAuthTokens } from 'remix/auth'

import type { PortableTrack } from './sources.ts'

export interface MatchResult {
  id: string
  title: string
  method: 'isrc' | 'search' | 'uri'
}

/** An authenticated session against a destination service, ready to match and write tracks. */
export interface DestinationSession {
  match(track: PortableTrack): Promise<MatchResult | null>
  createPlaylist(name: string, description: string): Promise<{ id: string; url: string }>
  addTracks(playlistId: string, trackIds: string[]): Promise<void>
}

export interface AccountInfo {
  accountName: string | null
  meta: Record<string, string>
}

/** Standard redirect-based OAuth (TIDAL, YouTube), driven by remix/auth. */
export interface OAuthConnect {
  kind: 'oauth'
  provider: OAuthProvider<any, string, OAuthTokens>
  /** Pull a display name and any per-account settings (e.g. catalog country) out of the OAuth result. */
  describeAccount(result: OAuthResult<any, string, OAuthTokens>): AccountInfo
}

/**
 * Apple Music: no OAuth redirect. The server signs a developer token, MusicKit JS in the browser
 * exchanges it for a Music User Token, and the browser posts that token back.
 */
export interface MusicKitConnect {
  kind: 'musickit'
  developerToken(): Promise<string>
  /** Validates a Music User Token from the browser and returns account details (e.g. storefront). */
  verifyUserToken(userToken: string): Promise<AccountInfo>
}

/** The signed-in user's own Spotify account: nothing extra to connect. */
export interface AccountConnect {
  kind: 'account'
}

export interface Destination {
  id: string
  name: string
  /** Shown on the transfer page so expectations are set before connecting. */
  notes: string
  connect: OAuthConnect | MusicKitConnect | AccountConnect
  openSession(accessToken: string, meta: Record<string, string>, userId: string): DestinationSession | Promise<DestinationSession>
}

export class DestinationError extends Error {
  override name = 'DestinationError'
  constructor(
    message: string,
    public fatal = false,
  ) {
    super(message)
  }
}
