import { formData } from 'remix/middleware/form-data'
import { redirect } from 'remix/response/redirect'
import { createController } from 'remix/router'

import { importHistoryInBackground } from '../../lib/history/import.ts'
import { enrichLibrary, getEnrichStatus, getMetadataCoverage } from '../../lib/enrich.ts'
import { getCoverage, listImports } from '../../lib/plays.ts'
import { syncUser } from '../../lib/sync.ts'
import { env } from '../../env.ts'
import { requireUser } from '../../middleware/auth.ts'
import { routes } from '../../routes.ts'
import { DataPage, type Flash } from './page.tsx'

const MB = 1024 * 1024

export default createController(routes.data, {
  middleware: [requireUser()],
  actions: {
    index(context) {
      let user = context.auth.identity
      return context.render(
        <DataPage
          user={user}
          coverage={getCoverage(user.id)}
          imports={listImports(user.id)}
          syncCron={env.syncCron}
          enrichment={getEnrichStatus(user.id)}
          metadata={getMetadataCoverage(user.id)}
          flash={context.session.get('flash') as Flash | undefined}
        />,
      )
    },

    upload: {
      // The full export ZIP can be tens of MB; it's parsed in memory, which is fine for a local app.
      middleware: [formData({ maxFileSize: 512 * MB, maxTotalSize: 1024 * MB, maxFiles: 50 })],
      async handler(context) {
        let user = context.auth.identity
        let files = (context.get(FormData) ?? new FormData()).getAll('files').filter((value): value is File => value instanceof File && value.size > 0)

        if (files.length === 0) {
          context.session.flash('flash', { tone: 'error', message: 'Choose your my_spotify_data.zip or the JSON files inside it.' })
          return redirect(routes.data.index.href(), 303)
        }

        let read = 0
        let inserted = 0
        try {
          for (let file of files) {
            let result = await importHistoryInBackground(user.id, file.name, await file.bytes())
            read += result.read
            inserted += result.inserted
          }
        } catch (error) {
          context.session.flash('flash', { tone: 'error', message: (error as Error).message })
          return redirect(routes.data.index.href(), 303)
        }

        startBackgroundEnrichment(user.id)
        context.session.flash('flash', {
          tone: 'success',
          message: `Imported ${inserted.toLocaleString()} new plays (${(read - inserted).toLocaleString()} were already here or duplicated by sync).`,
        })
        return redirect(routes.data.index.href(), 303)
      },
    },

    enrich(context) {
      startBackgroundEnrichment(context.auth.identity.id)
      return redirect(routes.data.index.href(), 303)
    },

    enrichStatus(context) {
      let userId = context.auth.identity.id
      return Response.json(
        { status: getEnrichStatus(userId), metadata: getMetadataCoverage(userId) },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    },

    async sync(context) {
      let result = await syncUser(context.auth.identity.id)
      context.session.flash(
        'flash',
        result.error
          ? { tone: 'error', message: result.error }
          : {
              tone: 'success',
              message: `Synced ${result.newPlays} new plays, resolved ${result.resolvedContexts} playlists, filled in ${result.enrichedTracks} tracks.`,
            },
      )
      return redirect(routes.data.index.href(), 303)
    },
  },
})

/** After an import, fetch artwork and ISRCs for the most-played tracks and artists without blocking. */
function startBackgroundEnrichment(userId: string) {
  if (env.demoUser) return
  void enrichLibrary(userId, { tracks: 500, artists: 150, paceMs: 120 }).catch((error) =>
    console.error('Background enrichment failed', error),
  )
}
