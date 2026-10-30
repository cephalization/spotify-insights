import type { OAuthTokens } from 'remix/auth'

// Small helpers shared by the custom OAuth providers (Spotify, TIDAL). Remix ships the provider
// runtime (state, PKCE verifier, session transaction) but keeps its token-exchange utilities internal.

export async function createCodeChallenge(verifier: string): Promise<string> {
  let digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return new Uint8Array(digest).toBase64({ alphabet: 'base64url', omitPadding: true })
}

interface TokenEndpointOptions {
  tokenEndpoint: string
  clientId: string
  clientSecret: string
}

interface TokenResponse {
  access_token: string
  refresh_token?: string
  token_type?: string
  expires_in?: number
  scope?: string
  error?: string
  error_description?: string
}

/** A token-endpoint failure. `code` is the OAuth error (e.g. `invalid_grant`) when the server sent one. */
export class OAuthTokenError extends Error {
  override name = 'OAuthTokenError'
  constructor(
    public status: number,
    public code: string | undefined,
    message: string,
  ) {
    super(message)
  }

  /** The grant itself is dead (revoked, expired, already rotated): reconnecting is the only fix. */
  get isRevoked() {
    return this.code === 'invalid_grant'
  }
}

export async function requestTokens(
  options: TokenEndpointOptions,
  params: Record<string, string>,
): Promise<OAuthTokens> {
  let response = await fetch(options.tokenEndpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${btoa(`${options.clientId}:${options.clientSecret}`)}`,
    },
    body: new URLSearchParams(params),
  })

  let body = (await response.json().catch(() => ({}))) as TokenResponse
  if (!response.ok || !body.access_token) {
    throw new OAuthTokenError(
      response.status,
      body.error,
      `Token request failed (${response.status}): ${body.error_description ?? body.error ?? 'unknown error'}`,
    )
  }

  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    tokenType: body.token_type,
    expiresAt: body.expires_in ? new Date(Date.now() + body.expires_in * 1000) : undefined,
    scope: body.scope?.split(/[\s,]+/).filter(Boolean),
  }
}

export function getCallbackCode(url: URL): string {
  let error = url.searchParams.get('error')
  if (error) throw new Error(`Authorization was denied: ${error}`)
  let code = url.searchParams.get('code')
  if (!code) throw new Error('Missing authorization code in callback')
  return code
}

/** Token bundles round-trip through JSON in the database, so revive the Date. */
export interface StoredTokens extends Omit<OAuthTokens, 'expiresAt'> {
  expiresAt?: string
}

export function serializeTokens(tokens: OAuthTokens): StoredTokens {
  return { ...tokens, expiresAt: tokens.expiresAt?.toISOString() }
}

export function reviveTokens(tokens: StoredTokens): OAuthTokens {
  return { ...tokens, expiresAt: tokens.expiresAt ? new Date(tokens.expiresAt) : undefined }
}

/** Refresh a minute early so a request never starts with a token about to expire. */
export function isExpired(tokens: OAuthTokens) {
  return tokens.expiresAt !== undefined && tokens.expiresAt.getTime() - 60_000 <= Date.now()
}
