import type { OAuthTokens } from 'remix/auth'

import { decryptJson, encryptJson } from './crypto.ts'
import { db } from './db.ts'
import { reviveTokens, serializeTokens, type StoredTokens } from './oauth.ts'

export interface User {
  id: string
  displayName: string
  imageUrl: string | null
  lastSyncedAt: number | null
  syncCursor: number | null
  /** IANA zone used for days, hours and "today" (the browser's; the server's until first seen). */
  timeZone: string
}

interface UserRow {
  id: string
  display_name: string | null
  image_url: string | null
  last_synced_at: number | null
  sync_cursor: number | null
  time_zone: string | null
}

function toUser(row: UserRow): User {
  return {
    id: row.id,
    displayName: row.display_name ?? row.id,
    imageUrl: row.image_url,
    lastSyncedAt: row.last_synced_at,
    syncCursor: row.sync_cursor,
    timeZone: row.time_zone ?? Temporal.Now.timeZoneId(),
  }
}

export function getUser(id: string): User | null {
  let row = db
    .query<UserRow, [string]>(
      'SELECT id, display_name, image_url, last_synced_at, sync_cursor, time_zone FROM users WHERE id = ?',
    )
    .get(id)
  return row ? toUser(row) : null
}

export function listUsersWithTokens(): User[] {
  return db
    .query<UserRow, []>(
      'SELECT id, display_name, image_url, last_synced_at, sync_cursor, time_zone FROM users WHERE tokens IS NOT NULL',
    )
    .all()
    .map(toUser)
}

export async function upsertUser(
  profile: { id: string; displayName: string | null; imageUrl: string | null },
  tokens: OAuthTokens,
) {
  db.query(
    `INSERT INTO users (id, display_name, image_url, tokens) VALUES ($id, $name, $image, $tokens)
     ON CONFLICT (id) DO UPDATE SET display_name = $name, image_url = $image, tokens = $tokens`,
  ).run({
    id: profile.id,
    name: profile.displayName,
    image: profile.imageUrl,
    tokens: await encryptJson(serializeTokens(tokens)),
  })
}

export async function getUserTokens(id: string): Promise<OAuthTokens | null> {
  let row = db.query<{ tokens: string | null }, [string]>('SELECT tokens FROM users WHERE id = ?').get(id)
  if (!row?.tokens) return null
  try {
    return reviveTokens(await decryptJson<StoredTokens>(row.tokens))
  } catch {
    // SESSION_SECRET changed; the user needs to log in again.
    return null
  }
}

export async function saveUserTokens(id: string, tokens: OAuthTokens) {
  db.query('UPDATE users SET tokens = ? WHERE id = ?').run(
    await encryptJson(serializeTokens(tokens)),
    id,
  )
}

export function clearUserTokens(id: string) {
  db.query('UPDATE users SET tokens = NULL WHERE id = ?').run(id)
}

export function markSynced(id: string, cursor: number | null) {
  db.query(
    'UPDATE users SET last_synced_at = ?, sync_cursor = coalesce(?, sync_cursor) WHERE id = ?',
  ).run(Date.now(), cursor, id)
}
