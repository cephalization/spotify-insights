import { finishExternalAuth, startExternalAuth } from 'remix/auth'
import { formData } from 'remix/middleware/form-data'
import { redirect } from 'remix/response/redirect'
import { createController } from 'remix/router'

import { env } from '../../env.ts'
import { requireUser } from '../../middleware/auth.ts'
import { createSpotifyClient, SpotifyAuthError } from '../../lib/spotify/client.ts'
import type { SpotifyPlaylist } from '../../lib/spotify/types.ts'
import { deleteConnection, listConnections, saveConnection } from '../../lib/transfer/connections.ts'
import { DESTINATION_INFO, getDestination } from '../../lib/transfer/destinations.ts'
import { FILE_FORMATS, fileName, isFileFormat, renderFile } from '../../lib/transfer/files.ts'
import { getJob, getJobItems, listJobs, resumeTransfer, startTransfer } from '../../lib/transfer/jobs.ts'
import { decodeSource, describeSource, ensureIsrc, loadSourceTracks } from '../../lib/transfer/sources.ts'
import { routes } from '../../routes.ts'
import { AppleConnectPage } from './apple-connect-page.tsx'
import { JobPage } from './job-page.tsx'
import { TransferPage } from './page.tsx'

export default createController(routes.transfer, {
  middleware: [requireUser()],
  actions: {
    async index(context) {
      let user = context.auth.identity
      let playlists: SpotifyPlaylist[] = []
      let error: string | undefined
      let reconnect = false
      try {
        playlists = await createSpotifyClient(user.id).myPlaylists()
      } catch (caught) {
        reconnect = caught instanceof SpotifyAuthError && !env.demoUser
        error = (caught as Error).message
      }

      let preselected = context.url.searchParams.get('source')
      let extraSource = preselected ? decodeSource(preselected) : null

      return context.render(
        <TransferPage
          user={user}
          playlists={playlists.map((playlist) => ({
            id: playlist.id,
            name: playlist.name,
            imageUrl: playlist.images?.at(-1)?.url ?? null,
            total: playlist.items?.total ?? playlist.tracks?.total ?? 0,
            readable: playlist.owner.id === user.id || playlist.collaborative,
            owner: playlist.owner.display_name ?? playlist.owner.id,
          }))}
          extraSource={extraSource ? { value: preselected!, label: describeSource(extraSource, user.id) } : null}
          connections={listConnections(user.id)}
          destinations={Object.entries(DESTINATION_INFO).map(([id, info]) => {
            let destination = getDestination(id)
            return { id, name: info.name, configured: Boolean(destination), notes: destination?.notes ?? '' }
          })}
          formats={Object.entries(FILE_FORMATS).map(([id, format]) => ({ id, label: format.label }))}
          jobs={listJobs(user.id)}
          error={error ?? (context.session.get('transferFlash') as string | undefined)}
          reconnect={reconnect}
        />,
      )
    },

    async download(context) {
      let user = context.auth.identity
      let source = decodeSource(context.url.searchParams.get('source') ?? '')
      let format = context.url.searchParams.get('format') ?? ''
      if (!source || !isFileFormat(format)) return new Response('Choose a source and a format', { status: 400 })

      let title = describeSource(source, user.id)
      let client = createSpotifyClient(user.id)
      let tracks = await loadSourceTracks(user.id, source, client)
      if (source.kind === 'top' || source.kind === 'forgotten') {
        // Plays imported from the export have no ISRC yet; look them up (cached) so the file is portable.
        // Best effort: if Spotify is unreachable, export what we have.
        try {
          for (let [index, track] of tracks.entries()) tracks[index] = await ensureIsrc(track, client)
        } catch (error) {
          console.warn('ISRC lookup stopped early:', (error as Error).message)
        }
      }
      return new Response(renderFile(format, title, tracks), {
        headers: {
          'Content-Type': FILE_FORMATS[format].type,
          'Content-Disposition': `attachment; filename="${fileName(title, format)}"`,
          'Cache-Control': 'no-store',
        },
      })
    },

    start: {
      middleware: [formData()],
      handler(context) {
        let user = context.auth.identity
        let form = context.get(FormData) ?? new FormData()
        let source = decodeSource(String(form.get('source') ?? ''))
        let destination = String(form.get('destination') ?? '')
        if (!source || !getDestination(destination)) {
          context.session.flash('transferFlash', 'Pick a source and a connected destination.')
          return redirect(routes.transfer.index.href(), 303)
        }
        let jobId = startTransfer(user.id, source, destination)
        return redirect(routes.transfer.job.href({ jobId: String(jobId) }), 303)
      },
    },

    job(context) {
      let user = context.auth.identity
      let job = getJob(user.id, Number(context.params.jobId))
      if (!job) return new Response('Transfer not found', { status: 404 })
      // Back from reconnecting Spotify: restart once, then drop the param so a reload can't restart it again.
      if (context.url.searchParams.has('resume')) {
        resumeTransfer(user.id, job.id)
        return redirect(routes.transfer.job.href({ jobId: String(job.id) }))
      }
      return context.render(<JobPage user={user} job={job} items={getJobItems(job.id)} />)
    },

    resume(context) {
      let jobId = Number(context.params.jobId)
      resumeTransfer(context.auth.identity.id, jobId)
      return redirect(routes.transfer.job.href({ jobId: String(jobId) }), 303)
    },

    jobStatus(context) {
      let job = getJob(context.auth.identity.id, Number(context.params.jobId))
      if (!job) return Response.json({ error: 'not found' }, { status: 404 })
      return Response.json(job, { headers: { 'Cache-Control': 'no-store' } })
    },

    async connect(context) {
      let destination = getDestination(context.params.service)
      if (!destination) return new Response('Unknown or unconfigured service', { status: 404 })
      if (destination.connect.kind === 'musickit') {
        let developerToken = await destination.connect.developerToken()
        return context.render(<AppleConnectPage user={context.auth.identity} developerToken={developerToken} />, {
          headers: { 'Cache-Control': 'no-store' },
        })
      }
      if (destination.connect.kind !== 'oauth') return new Response('Nothing to connect', { status: 404 })
      return startExternalAuth(destination.connect.provider, context, {
        transactionKey: `oauth:${destination.id}`,
        returnTo: routes.transfer.index.href(),
      })
    },

    async connectCallback(context) {
      let destination = getDestination(context.params.service)
      if (destination?.connect.kind !== 'oauth') return new Response('Unknown or unconfigured service', { status: 404 })
      try {
        let { result } = await finishExternalAuth(destination.connect.provider, context, {
          transactionKey: `oauth:${destination.id}`,
        })
        let { accountName, meta } = destination.connect.describeAccount(result)
        await saveConnection(context.auth.identity.id, destination.id, accountName, meta, result.tokens)
      } catch (error) {
        context.session.flash('transferFlash', `Connecting ${destination.name} failed: ${(error as Error).message}`)
      }
      return redirect(routes.transfer.index.href())
    },

    connectToken: {
      middleware: [formData()],
      async handler(context) {
        let destination = getDestination(context.params.service)
        if (destination?.connect.kind !== 'musickit') return new Response('Unknown or unconfigured service', { status: 404 })
        let userToken = String(context.get(FormData)?.get('userToken') ?? '')
        if (!userToken) return new Response('Missing Music User Token', { status: 400 })
        try {
          let { accountName, meta } = await destination.connect.verifyUserToken(userToken)
          await saveConnection(context.auth.identity.id, destination.id, accountName, meta, { accessToken: userToken })
        } catch (error) {
          return new Response(`Apple Music rejected the token: ${(error as Error).message}`, { status: 400 })
        }
        return redirect(routes.transfer.index.href(), 303)
      },
    },

    disconnect: {
      middleware: [formData()],
      handler(context) {
        deleteConnection(context.auth.identity.id, context.params.service)
        return redirect(routes.transfer.index.href(), 303)
      },
    },
  },
})
