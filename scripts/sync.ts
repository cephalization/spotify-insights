// One-off sync for every connected user, e.g. from an OS-level scheduler when the server isn't running:
//   bun run sync
// To register it with launchd/crontab via Bun: Bun.cron('./scripts/sync.ts', '*/30 * * * *', 'spotify-insights-sync')

import { syncAllUsers } from '../app/lib/sync.ts'

export default {
  // Bun.cron OS-level jobs call scheduled(); running the file directly falls through to the bottom.
  async scheduled() {
    await run()
  },
}

async function run() {
  for (let result of await syncAllUsers()) {
    console.log(result.error ? `${result.userId}: ${result.error}` : `${result.userId}: +${result.newPlays} plays, ${result.enrichedTracks} tracks enriched`)
  }
}

if (import.meta.main) await run()
