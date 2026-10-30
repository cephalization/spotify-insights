import { clientEntry, type Handle } from 'remix/component'

// Live view of the background artwork/metadata fetch on the Data page.

interface Progress {
  done: number
  total: number
}

interface Snapshot {
  status: { running: boolean; phase: string; tracks: Progress; artists: Progress; error?: string }
  metadata: { tracks: number; withMetadata: number; artists: number; withImages: number }
}

function Bar(handle: Handle<{ label: string; value: number; max: number; detail: string }>) {
  return () => {
    let { label, value, max, detail } = handle.props
    let percent = max ? Math.min(100, Math.round((value / max) * 100)) : 0
    return (
      <div>
        <div class="flex justify-between text-xs">
          <span class="text-ink-200">{label}</span>
          <span class="text-ink-400 tabular-nums">{detail}</span>
        </div>
        <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/5">
          <div
            class="h-full rounded-full bg-gradient-to-r from-accent-500 to-brand-400 transition-[width] duration-700"
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>
    )
  }
}

export const EnrichProgress = clientEntry(
  import.meta.url,
  function EnrichProgress(handle: Handle<{ statusUrl: string; initial: Snapshot }>) {
    let snapshot = handle.props.initial

    handle.queueTask(async () => {
      while (snapshot.status.running && !handle.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 2000))
        try {
          let response = await fetch(handle.props.statusUrl, { signal: handle.signal })
          if (response.ok) {
            snapshot = (await response.json()) as Snapshot
            handle.update()
          }
        } catch {
          if (handle.signal.aborted) return
        }
      }
    })

    return () => {
      let { status, metadata } = snapshot
      return (
        <div class="space-y-3">
          {status.running ? (
            <p class="flex items-center gap-2 text-sm">
              <span class="size-2 animate-pulse rounded-full bg-accent-400" aria-hidden="true" />
              Fetching {status.phase === 'artists' ? 'artist images' : 'track artwork'}… {status.phase === 'artists' ? status.artists.done : status.tracks.done}/
              {status.phase === 'artists' ? status.artists.total : status.tracks.total}
            </p>
          ) : null}
          <Bar
            label="Tracks with artwork & ISRC"
            value={metadata.withMetadata}
            max={metadata.tracks}
            detail={`${metadata.withMetadata.toLocaleString()} / ${metadata.tracks.toLocaleString()}`}
          />
          <Bar
            label="Artist images"
            value={metadata.withImages}
            max={metadata.artists}
            detail={`${metadata.withImages.toLocaleString()} / ${metadata.artists.toLocaleString()}`}
          />
          {status.error ? <p class="text-xs text-amber-200">Paused: {status.error}</p> : null}
        </div>
      )
    }
  },
)
