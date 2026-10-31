import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

// Bun loads .env automatically, so this module only validates and types what's there. Nothing here is
// fatal: a fresh checkout boots straight into a setup checklist instead of crashing.

function optional(name: string): string | undefined {
  let value = Bun.env[name]?.trim()
  return value ? value : undefined
}

const nodeEnv = Bun.env.NODE_ENV ?? 'development'
const databasePath = optional('DATABASE_PATH') ?? 'data/insights.sqlite'

/**
 * SESSION_SECRET signs cookies and encrypts tokens at rest. If it isn't set, generate one once and keep
 * it next to the database, so first boot needs no configuration and restarts don't sign you out.
 */
function sessionSecret(): { value: string; source: 'env' | 'file' | 'test' } {
  let fromEnv = optional('SESSION_SECRET')
  if (fromEnv) return { value: fromEnv, source: 'env' }
  if (nodeEnv === 'test') return { value: 'test-session-secret', source: 'test' }

  let file = `${dirname(databasePath)}/.session-secret`
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, crypto.getRandomValues(new Uint8Array(32)).toBase64())
    chmodSync(file, 0o600)
  }
  return { value: readFileSync(file, 'utf8').trim(), source: 'file' }
}

const secret = sessionSecret()

export const env = {
  nodeEnv,
  port: Number(optional('PORT') ?? 44100),
  /** Interface to bind. 127.0.0.1 keeps it on this machine; 0.0.0.0 exposes it to your network. */
  host: optional('HOST') ?? '127.0.0.1',
  /** Serve HTTPS directly from Bun.serve. Spotify requires HTTPS redirect URIs for anything but loopback. */
  tls: optional('TLS_CERT_PATH') && optional('TLS_KEY_PATH') ? { certPath: optional('TLS_CERT_PATH')!, keyPath: optional('TLS_KEY_PATH')! } : undefined,
  appOrigin: optional('APP_ORIGIN') ?? 'http://127.0.0.1:44100',
  sessionSecret: secret.value,
  sessionSecretSource: secret.source,
  databasePath,
  syncCron: optional('SYNC_CRON') ?? '*/10 * * * *',
  /**
   * Only `bun run demo` sets this, as an in-process global before the app loads: every request is
   * authenticated as the seeded user. It deliberately can't be enabled through .env or the environment.
   */
  demoUser: (globalThis as { __insightsDemoUser?: string }).__insightsDemoUser,
  spotify:
    credentials('SPOTIFY') ?? (nodeEnv === 'test' ? { clientId: 'test-client', clientSecret: 'test-secret' } : undefined),
  tidal: credentials('TIDAL'),
  google: credentials('GOOGLE'),
  appleMusic: appleMusic(),
}

function appleMusic() {
  let teamId = optional('APPLE_MUSIC_TEAM_ID')
  let keyId = optional('APPLE_MUSIC_KEY_ID')
  let privateKey = optional('APPLE_MUSIC_PRIVATE_KEY')
  let privateKeyPath = optional('APPLE_MUSIC_PRIVATE_KEY_PATH')
  return teamId && keyId && (privateKey || privateKeyPath) ? { teamId, keyId, privateKey, privateKeyPath } : undefined
}

function credentials(prefix: string) {
  let clientId = optional(`${prefix}_CLIENT_ID`)
  let clientSecret = optional(`${prefix}_CLIENT_SECRET`)
  return clientId && clientSecret ? { clientId, clientSecret } : undefined
}

export const isProduction = env.nodeEnv === 'production'

/** Spotify's redirect URI for this deployment, shown in setup instructions. */
export const spotifyRedirectUri = new URL('/auth/spotify/callback', env.appOrigin).toString()
