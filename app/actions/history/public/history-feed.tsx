import { clientEntry, on, type Handle } from 'remix/component'

import { QueueButton } from '../../../ui/public/queue-button.tsx'

// Infinite scroll over the whole play log. The server renders the first page; this island fetches
// older pages from the JSON endpoint as the bottom of the list nears the viewport. Rows arrive
// pre-formatted, so the browser only lays them out.

export interface FeedRow {
  id: number
  day: string
  dayLabel: string
  time: string
  trackName: string
  trackUri: string | null
  trackHref: string
  artistName: string
  artistHref: string
  albumName: string | null
  albumHref: string | null
  imageUrl: string | null
  contextName: string | null
  contextHref: string | null
  played: string
  skipped: boolean
}

interface FeedPage {
  rows: FeedRow[]
  next: string | null
  timeZone?: string
}

/** Start loading when the bottom of the list is within this many pixels of the viewport. */
const PREFETCH_PX = 1600

function Row(handle: Handle<{ row: FeedRow }>) {
  return () => {
    let { row } = handle.props
    return (
      <li class="group flex items-center gap-3 py-2">
        <span class="w-16 shrink-0 text-right text-xs text-ink-500 tabular-nums">{row.time}</span>
        {row.imageUrl ? (
          <img src={row.imageUrl} alt="" loading="lazy" decoding="async" class="size-10 shrink-0 rounded-md object-cover" />
        ) : (
          <span class="grid size-10 shrink-0 place-items-center rounded-md bg-ink-800 text-ink-500">♪</span>
        )}
        <span class="min-w-0 flex-1">
          <a href={row.trackHref} target="_blank" rel="noreferrer" class="block truncate text-sm font-medium hover:text-brand-300 hover:underline">
            {row.trackName}
          </a>
          <span class="block truncate text-xs text-ink-400">
            <a href={row.artistHref} class="hover:text-ink-50 hover:underline">
              {row.artistName}
            </a>
            {row.albumName && row.albumHref ? (
              <>
                <span class="text-ink-600"> · </span>
                <a href={row.albumHref} target="_blank" rel="noreferrer" class="hover:text-ink-50 hover:underline">
                  {row.albumName}
                </a>
              </>
            ) : null}
          </span>
        </span>
        {row.contextName && row.contextHref ? (
          <a
            href={row.contextHref}
            target="_blank"
            rel="noreferrer"
            title={`Played from ${row.contextName}`}
            class="hidden max-w-56 shrink truncate rounded-full bg-white/5 px-2.5 py-1 text-xs text-ink-300 hover:bg-white/10 hover:text-ink-50 md:block 2xl:max-w-80"
          >
            ▤ {row.contextName}
          </a>
        ) : null}
        {row.skipped ? <span class="hidden rounded-full bg-amber-400/10 px-2 py-0.5 text-[11px] text-amber-200 sm:inline">skipped</span> : null}
        <QueueButton uri={row.trackUri} name={row.trackName} />
        <span class="w-12 shrink-0 text-right text-xs text-ink-500 tabular-nums" title="Time played">
          {row.played}
        </span>
      </li>
    )
  }
}

export const HistoryFeed = clientEntry(
  import.meta.url,
  function HistoryFeed(
    handle: Handle<{ pageUrl: string; initial: FeedPage; timeZone: string; from: string | null; cookieName: string }>,
  ) {
    let rows = [...handle.props.initial.rows]
    let next = handle.props.initial.next
    let loading = false
    let failed = false
    // Times and day groupings follow the browser's zone, not the server's.
    let timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

    async function fetchPage(params: Record<string, string>) {
      let url = new URL(handle.props.pageUrl, location.href)
      url.searchParams.set('tz', timeZone)
      for (let [key, value] of Object.entries(params)) url.searchParams.set(key, value)
      let response = await fetch(url, { signal: handle.signal, headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(String(response.status))
      return (await response.json()) as FeedPage
    }

    async function loadMore() {
      if (loading || !next || handle.signal.aborted) return
      loading = true
      failed = false
      handle.update()
      try {
        let page = await fetchPage({ cursor: next })
        rows.push(...page.rows)
        next = page.next
      } catch {
        if (handle.signal.aborted) return
        failed = true
      }
      loading = false
      await handle.update()
      // A tall screen may still show the bottom after one page.
      check()
    }

    function check() {
      if (failed || loading || !next) return
      let remaining = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight)
      if (remaining < PREFETCH_PX) void loadMore()
    }

    handle.queueTask(async () => {
      // Server renders read this cookie, so later visits are right on first paint.
      document.cookie = `${handle.props.cookieName}=${encodeURIComponent(timeZone)}; path=/; max-age=31536000; samesite=lax`

      if (timeZone !== handle.props.timeZone) {
        // First visit (no cookie yet) or the browser moved zones: redo the first page in this zone.
        loading = true
        handle.update()
        try {
          let page = await fetchPage(handle.props.from ? { date: handle.props.from } : {})
          rows = [...page.rows]
          next = page.next
        } catch {
          if (handle.signal.aborted) return
        }
        loading = false
        await handle.update()
      }

      let options = { passive: true, signal: handle.signal }
      window.addEventListener('scroll', check, options)
      window.addEventListener('resize', check, options)
      check()
    })

    return () => {
      // Group consecutive rows under a sticky day header.
      let groups: { day: string; label: string; rows: FeedRow[] }[] = []
      for (let row of rows) {
        let group = groups.at(-1)
        if (group?.day === row.day) group.rows.push(row)
        else groups.push({ day: row.day, label: row.dayLabel, rows: [row] })
      }

      return (
        <div>
          {groups.map((group) => (
            <section key={group.day} class="mb-2">
              <h2 class="sticky top-[57px] z-10 -mx-4 border-b border-white/5 bg-ink-900 px-4 py-2 sm:-mx-6 sm:px-6">
                <span class="text-sm font-semibold">{group.label}</span>
              </h2>
              <ol class="divide-y divide-white/5">
                {group.rows.map((row) => (
                  <Row key={row.id} row={row} />
                ))}
              </ol>
            </section>
          ))}

          <div class="py-8 text-center text-sm text-ink-400" aria-live="polite">
            {loading ? (
              <span class="inline-flex items-center gap-2">
                <span class="size-2 animate-pulse rounded-full bg-brand-400" aria-hidden="true" />
                Loading older plays…
              </span>
            ) : failed ? (
              <button type="button" class="btn-ghost" mix={on('click', () => void loadMore())}>
                Couldn't load more. Try again
              </button>
            ) : next ? (
              <button type="button" class="btn-ghost" mix={on('click', () => void loadMore())}>
                Load older plays
              </button>
            ) : rows.length ? (
              <span>That's the beginning of your history. {rows.length.toLocaleString()} plays shown.</span>
            ) : null}
          </div>
        </div>
      )
    }
  },
)
