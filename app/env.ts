// Bun loads .env automatically, so this module only validates and types what's there.

function optional(name: string): string | undefined {
  let value = Bun.env[name]?.trim()
  return value ? value : undefined
}

function required(name: string): string {
  let value = optional(name)
  if (value === undefined) {
    if (Bun.env.NODE_ENV === 'test') return `test-${name.toLowerCase()}`
    throw new Error(`Missing ${name}. Run \`bun run setup\` or copy .env.example to .env.`)
  }
  return value
}

export const env = {
  nodeEnv: Bun.env.NODE_ENV ?? 'development',
  port: Number(optional('PORT') ?? 44100),
  appOrigin: optional('APP_ORIGIN') ?? 'http://127.0.0.1:44100',
  sessionSecret: required('SESSION_SECRET'),
  databasePath: optional('DATABASE_PATH') ?? 'data/insights.sqlite',
  syncCron: optional('SYNC_CRON') ?? '*/30 * * * *',
  /** Set by `bun run demo`: every request is authenticated as this seeded user. Never set in real use. */
  demoUser: optional('DEMO_USER'),
  spotify: {
    clientId: required('SPOTIFY_CLIENT_ID'),
    clientSecret: required('SPOTIFY_CLIENT_SECRET'),
  },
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
