import type { Handle } from 'remix/component'

import { destinationName } from '../../lib/transfer/destinations.ts'
import type { TransferItem, TransferJob } from '../../lib/transfer/jobs.ts'
import { RECONNECT_SPOTIFY, SPOTIFY_DESTINATION_ID } from '../../lib/transfer/spotify.ts'
import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { AppShell } from '../../ui/layout.tsx'
import { JobProgress } from '../../ui/public/job-progress.tsx'
import { PendingForm } from '../../ui/public/pending-form.tsx'
import { SpotifyLink } from '../../ui/spotify-link.tsx'

const STATUS_STYLES: Record<TransferItem['status'], string> = {
  pending: 'text-ink-500',
  matched: 'text-brand-300',
  not_found: 'text-amber-200',
  error: 'text-rose-300',
}

const STATUS_LABELS: Record<TransferItem['status'], string> = {
  pending: 'Pending',
  matched: 'Matched',
  not_found: 'Not found',
  error: 'Error',
}

export function JobPage(handle: Handle<{ user: User; job: TransferJob; items: TransferItem[] }>) {
  return () => {
    let { user, job, items } = handle.props
    let missing = items.filter((item) => item.status === 'not_found' || item.status === 'error')
    let onSpotify = job.destination === SPOTIFY_DESTINATION_ID
    let needsReconnect = job.status === 'failed' && onSpotify && Boolean(job.error?.includes(RECONNECT_SPOTIFY))

    return (
      <AppShell
        user={user}
        section="transfer"
        title={job.sourceName}
        actions={
          job.playlistUrl ? (
            <a href={job.playlistUrl} target="_blank" rel="noreferrer" class="btn-primary">
              Open in {destinationName(job.destination)} ↗
            </a>
          ) : null
        }
      >
        <p class="-mt-5 mb-6 text-sm text-ink-400">
          {onSpotify ? 'New private playlist in your Spotify account' : `Spotify → ${destinationName(job.destination)}`} ·{' '}
          <a href={routes.transfer.index.href()} class="underline">
            back to Playlists
          </a>
        </p>

        <section class="card space-y-4 p-5">
          <JobProgress
            statusUrl={routes.transfer.jobStatus.href({ jobId: String(job.id) })}
            initial={{
              status: job.status,
              total: job.total,
              processed: job.processed,
              matched: job.matched,
              error: job.error,
              playlistUrl: job.playlistUrl,
            }}
          />
          {needsReconnect ? (
            // Spotify's consent screen returns here with resume=1, which restarts this job once.
            <a
              data-rmx-document
              href={`${routes.auth.login.href()}?returnTo=${encodeURIComponent(`${routes.transfer.job.href({ jobId: String(job.id) })}?resume=1`)}`}
              class="btn-primary"
            >
              {RECONNECT_SPOTIFY}
            </a>
          ) : job.status === 'failed' ? (
            <PendingForm
              action={routes.transfer.resume.href({ jobId: String(job.id) })}
              buttonClass="btn-ghost"
              label={job.matched > 0 ? `Resume (keeps ${job.matched} matches)` : 'Retry'}
              pendingLabel="Resuming…"
            />
          ) : null}
        </section>

        {missing.length > 0 && job.status === 'done' ? (
          <p class="mt-4 text-sm text-amber-100">
            {missing.length} tracks couldn't be matched automatically. They're listed below so you can add them by hand.
          </p>
        ) : null}

        {items.length > 0 ? (
          <section class="card mt-4 overflow-hidden">
            <table class="w-full text-left text-sm">
              <thead class="bg-white/[0.03] text-xs text-ink-400">
                <tr>
                  <th class="px-4 py-2.5 font-medium">#</th>
                  <th class="px-4 py-2.5 font-medium">Spotify track</th>
                  <th class="hidden px-4 py-2.5 font-medium md:table-cell">ISRC</th>
                  <th class="px-4 py-2.5 font-medium">Match</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-white/5">
                {items.map((item) => (
                  <tr key={item.position}>
                    <td class="px-4 py-2 text-ink-500 tabular-nums">{item.position + 1}</td>
                    <td class="max-w-0 px-4 py-2">
                      <SpotifyLink
                        uri={item.spotifyUri}
                        query={`${item.trackName} ${item.artistName}`}
                        class="block truncate font-medium hover:text-brand-300 hover:underline"
                      >
                        {item.trackName}
                      </SpotifyLink>
                      <p class="truncate text-xs text-ink-400">{item.artistName}</p>
                    </td>
                    <td class="hidden px-4 py-2 font-mono text-xs text-ink-400 md:table-cell">{item.isrc ?? '—'}</td>
                    <td class="max-w-0 px-4 py-2">
                      <p class={`text-xs font-semibold ${STATUS_STYLES[item.status]}`}>
                        {STATUS_LABELS[item.status]}
                        {item.matchMethod && item.matchMethod !== 'uri' ? <span class="font-normal text-ink-500"> · via {item.matchMethod}</span> : null}
                      </p>
                      {item.destTitle ? <p class="truncate text-xs text-ink-400">{item.destTitle}</p> : null}
                      {item.error ? <p class="truncate text-xs text-rose-300/80">{item.error}</p> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : null}
      </AppShell>
    )
  }
}
