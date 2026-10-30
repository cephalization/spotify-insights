import { refreshExternalAuth, type OAuthProvider, type OAuthTokens } from 'remix/auth'

import { decryptJson, encryptJson } from '../crypto.ts'
import { db } from '../db.ts'
import { isExpired, reviveTokens, serializeTokens, type StoredTokens } from '../oauth.ts'

// OAuth connections to transfer destinations, stored per Spotify user with encrypted tokens.

export interface Connection {
  service: string
  accountName: string | null
  meta: Record<string, string>
}

export async function saveConnection(
  userId: string,
  service: string,
  accountName: string | null,
  meta: Record<string, string>,
  tokens: OAuthTokens,
) {
  db.query(
    `INSERT INTO connections (user_id, service, account_name, account_meta, tokens) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, service) DO UPDATE SET account_name = excluded.account_name,
       account_meta = excluded.account_meta, tokens = excluded.tokens`,
  ).run(userId, service, accountName, JSON.stringify(meta), await encryptJson(serializeTokens(tokens)))
}

export function listConnections(userId: string): Connection[] {
  return db
    .query<{ service: string; account_name: string | null; account_meta: string | null }, [string]>(
      'SELECT service, account_name, account_meta FROM connections WHERE user_id = ?',
    )
    .all(userId)
    .map((row) => ({ service: row.service, accountName: row.account_name, meta: JSON.parse(row.account_meta ?? '{}') }))
}

export function deleteConnection(userId: string, service: string) {
  db.query('DELETE FROM connections WHERE user_id = ? AND service = ?').run(userId, service)
}

/** Returns a valid access token for a connection, refreshing (and persisting) it when needed. */
export async function getConnectionToken(
  userId: string,
  service: string,
  /** OAuth provider used to refresh expired tokens; Apple Music user tokens can't be refreshed. */
  provider?: OAuthProvider<any, string, OAuthTokens>,
): Promise<{ accessToken: string; meta: Record<string, string> } | null> {
  let row = db
    .query<{ tokens: string; account_meta: string | null }, [string, string]>(
      'SELECT tokens, account_meta FROM connections WHERE user_id = ? AND service = ?',
    )
    .get(userId, service)
  if (!row) return null

  let tokens: OAuthTokens
  try {
    tokens = reviveTokens(await decryptJson<StoredTokens>(row.tokens))
  } catch {
    return null
  }

  if (isExpired(tokens) && tokens.refreshToken && provider) {
    let refreshed = (await refreshExternalAuth(provider, tokens)).tokens
    tokens = { ...refreshed, refreshToken: refreshed.refreshToken ?? tokens.refreshToken }
    db.query('UPDATE connections SET tokens = ? WHERE user_id = ? AND service = ?').run(
      await encryptJson(serializeTokens(tokens)),
      userId,
      service,
    )
  }
  return { accessToken: tokens.accessToken, meta: JSON.parse(row.account_meta ?? '{}') }
}
