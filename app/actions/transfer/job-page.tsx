import type { Handle } from 'remix/component'

import { DESTINATION_INFO, type DestinationId } from '../../lib/transfer/destinations.ts'
import type { TransferItem, TransferJob } from '../../lib/transfer/jobs.ts'
import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { AppShell } from '../../ui/layout.tsx'
import { JobProgress } from '../../ui/public/job-progress.tsx'
import { PendingForm } from '../../ui/public/pending-form.tsx'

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

    return (
      <AppShell
        user={user}
        section="transfer"
        title={job.sourceName}
        actions={
          job.playlistUrl ? (
            <a href={job.playlistUrl} target="_blank" rel="noreferrer" class="btn-primary">
              Open in {DESTINATION_INFO[job.destination as DestinationId]?.name ?? job.destination} ↗
            </a>
          ) : null
        }
      >
        <p class="-mt-5 mb-6 text-sm text-ink-400">
          Spotify → {DESTINATION_INFO[job.destination as DestinationId]?.name ?? job.destination} ·{' '}
          <a href={routes.transfer.index.href()} class="underline">
            back to Transfer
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
          {job.status === 'failed' ? (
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
                      <p class="truncate font-medium">{item.trackName}</p>
                      <p class="truncate text-xs text-ink-400">{item.artistName}</p>
                    </td>
                    <td class="hidden px-4 py-2 font-mono text-xs text-ink-400 md:table-cell">{item.isrc ?? '—'}</td>
                    <td class="max-w-0 px-4 py-2">
                      <p class={`text-xs font-semibold ${STATUS_STYLES[item.status]}`}>
                        {STATUS_LABELS[item.status]}
                        {item.matchMethod ? <span class="font-normal text-ink-500"> · via {item.matchMethod}</span> : null}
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
