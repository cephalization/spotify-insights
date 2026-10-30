import { env } from './app/env.ts'
import { db } from './app/lib/db.ts'
import { syncAllUsers } from './app/lib/sync.ts'
import { router } from './app/router.ts'

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: env.port,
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
const syncJob = Bun.cron(env.syncCron, async () => {
  for (let result of await syncAllUsers()) {
    let summary = result.error ? `error: ${result.error}` : `+${result.newPlays} plays`
    console.log(`[sync] ${result.userId}: ${summary}`)
  }
})

console.log(`Spotify Insights on ${env.appOrigin} (listening on ${server.url})`)
console.log(`Recently-played sync scheduled: ${syncJob.cron}`)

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
