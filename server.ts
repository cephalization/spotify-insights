import { env } from './app/env.ts'
import { db } from './app/lib/db.ts'
import { fillArtwork } from './app/lib/artwork.ts'
import { syncAllUsers } from './app/lib/sync.ts'
import { recoverInterruptedJobs } from './app/lib/transfer/jobs.ts'
import { router } from './app/router.ts'

recoverInterruptedJobs()

const server = Bun.serve({
  hostname: env.host,
  port: env.port,
  tls: env.tls ? { cert: Bun.file(env.tls.certPath), key: Bun.file(env.tls.keyPath) } : undefined,
  // Static routes are matched by Bun natively before anything reaches the Remix router.
  routes: {
    '/healthz': new Response('ok'),
  },
  async fetch(request) {
    try {
      return await router.fetch(request)
    } catch (error) {
      console.error(error)
      return new Response('Internal Server Error', { status: 500 })
    }
  },
})

// In-process scheduler (Bun 1.3+): poll recently-played so no listening falls outside the 50-play window.
async function runSync(reason: string) {
  try {
    for (let result of await syncAllUsers()) {
      let summary = result.error ? `error: ${result.error}` : `+${result.newPlays} plays`
      console.log(`[sync:${reason}] ${result.userId}: ${summary}`)
    }
  } catch (error) {
    console.error(`[sync:${reason}] run failed`, error)
  }
  // Artwork for new and imported tracks; runs in the background and is a no-op when nothing's missing.
  void fillArtwork().catch((error) => console.error('[artwork] failed', error))
}

const syncJob = Bun.cron(env.syncCron, () => runSync('cron'))

// Catch up right away after a restart: Spotify only remembers the last 50 plays, so waiting for the
// next scheduled run would widen the window in which listening can fall off the end.
if (!env.demoUser) void runSync('startup')

// Background work (enrichment, transfers) is fire-and-forget; log stray failures instead of exiting.
process.on('unhandledRejection', (error) => console.error('[unhandled rejection]', error))

printBanner()

function printBanner() {
  let { plays, users } = db
    .query<{ plays: number; users: number }, []>('SELECT (SELECT count(*) FROM plays) AS plays, (SELECT count(*) FROM users) AS users')
    .get()!
  let mark = (on: unknown) => (on ? '\x1b[32m✓\x1b[0m' : '\x1b[2m·\x1b[0m')
  let dim = (text: string) => `\x1b[2m${text}\x1b[0m`
  console.log(
    [
      '',
      `  \x1b[1m♫ Spotify Insights\x1b[0m  ${env.appOrigin}${env.demoUser ? dim('  (demo mode)') : ''}`,
      ...(env.host !== '127.0.0.1' && env.host !== 'localhost' ? [`  ${dim(`listening on ${env.host}:${env.port}${env.tls ? ' (HTTPS)' : ''} — reachable from your network`)}`] : []),
      '',
      `  ${mark(env.spotify)} Spotify app ${env.spotify ? '' : dim('— not configured, run `bun run setup`')}`,
      `  ${mark(env.appleMusic)} Apple Music ${dim('transfers')}`,
      `  ${mark(env.tidal)} TIDAL ${dim('transfers')}`,
      `  ${mark(env.google)} YouTube Music ${dim('transfers')}`,
      '',
      `  ${dim(`${plays.toLocaleString()} plays · ${users} user${users === 1 ? '' : 's'} · ${env.databasePath}`)}`,
      `  ${dim(`sync: ${syncJob.cron}${env.sessionSecretSource === 'file' ? ' · session secret auto-generated' : ''}`)}`,
      '',
    ].join('\n'),
  )
}

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  syncJob.stop()
  await server.stop()
  db.close()
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
