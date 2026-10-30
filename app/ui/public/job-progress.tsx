import { clientEntry, navigate, type Handle } from 'remix/component'

// Polls the job's JSON status while a transfer runs, then reloads the server-rendered page so the
// per-track match report appears.

interface JobSnapshot {
  status: string
  total: number
  processed: number
  matched: number
  error: string | null
  playlistUrl: string | null
}

const ACTIVE = new Set(['queued', 'loading', 'matching', 'writing'])

const LABELS: Record<string, string> = {
  queued: 'Queued',
  loading: 'Loading tracks from Spotify',
  matching: 'Matching tracks',
  writing: 'Creating playlist',
  done: 'Done',
  failed: 'Failed',
}

export const JobProgress = clientEntry(
  import.meta.url,
  function JobProgress(handle: Handle<{ statusUrl: string; initial: JobSnapshot }>) {
    let job = handle.props.initial

    handle.queueTask(async () => {
      while (ACTIVE.has(job.status) && !handle.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 1500))
        try {
          let response = await fetch(handle.props.statusUrl, { signal: handle.signal })
          if (!response.ok) continue
          job = (await response.json()) as JobSnapshot
          handle.update()
        } catch {
          if (handle.signal.aborted) return
        }
      }
      if (!handle.signal.aborted && !ACTIVE.has(handle.props.initial.status)) return
      if (!handle.signal.aborted) navigate(location.href, { history: 'replace', resetScroll: 'manual' })
    })

    return () => {
      let percent = job.total ? Math.round((job.processed / job.total) * 100) : 0
      let active = ACTIVE.has(job.status)
      return (
        <div class="space-y-3">
          <div class="flex items-center justify-between text-sm">
            <span class="flex items-center gap-2 font-medium">
              {active ? (
                <span class="size-2 animate-pulse rounded-full bg-brand-400" aria-hidden="true" />
              ) : null}
              {LABELS[job.status] ?? job.status}
            </span>
            <span class="text-ink-400 tabular-nums">
              {job.processed}/{job.total || '?'} processed · {job.matched} matched
            </span>
          </div>
          <div
            class="h-2 overflow-hidden rounded-full bg-white/5"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div
              class="h-full rounded-full bg-gradient-to-r from-brand-600 to-brand-400 transition-[width] duration-500"
              style={{ width: `${job.status === 'done' ? 100 : percent}%` }}
            />
          </div>
          {job.error ? <p class="text-sm text-rose-300">{job.error}</p> : null}
        </div>
      )
    }
  },
)
