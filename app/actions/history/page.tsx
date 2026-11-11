import type { Handle } from 'remix/component'

import type { HistoryPage as HistoryPageData } from '../../lib/history.ts'
import type { DataCoverage } from '../../lib/plays.ts'
import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { formatNumber } from '../../ui/format.ts'
import { AppShell, EmptyState } from '../../ui/layout.tsx'
import { HistoryFeed } from './public/history-feed.tsx'

import { TIME_ZONE_COOKIE } from '../../lib/timezone.ts'

const formatDay = (day: string | undefined) =>
  day ? Temporal.PlainDate.from(day).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''

interface HistoryPageProps {
  user: User
  coverage: DataCoverage
  page: HistoryPageData
  /** YYYY-MM-DD when jumped to a date. */
  from: string | null
  years: number[]
  /** The zone the page was rendered in. */
  timeZone: string
  range: { min: string; max: string } | null
}

export function HistoryPage(handle: Handle<HistoryPageProps>) {
  return () => {
    let { user, coverage, page, from, years, timeZone, range } = handle.props
    let index = routes.history.index.href()

    if (!coverage.total) {
      return (
        <AppShell user={user} section="history" title="History">
          <EmptyState title="No plays yet">
            Import your streaming history on <a href={routes.data.index.href()} class="underline">Data &amp; Sync</a>, or wait for the
            next sync to pick up recent plays.
          </EmptyState>
        </AppShell>
      )
    }

    return (
      <AppShell user={user} section="history" title="History">
        <p class="-mt-5 mb-6 max-w-2xl text-sm text-ink-400">
          Every play, newest first: {formatNumber(coverage.total)} since {formatDay(range?.min)}. Keep scrolling to go back in time.
        </p>

        {/* Jumps reload the page so the feed starts fresh from the chosen date. */}
        <div class="card mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2">
          <form method="get" action={index} data-rmx-document class="flex items-center gap-2">
            <label class="text-xs text-ink-400" for="history-date">
              Jump to
            </label>
            <input
              id="history-date"
              type="date"
              name="date"
              defaultValue={from ?? ''}
              min={range?.min}
              max={range?.max}
              class="rounded-lg border border-white/10 bg-ink-900 px-2 py-1 text-sm [color-scheme:dark]"
            />
            <button type="submit" class="btn-ghost py-1 text-sm">
              Go
            </button>
          </form>
          <nav class="flex w-full min-w-0 gap-1 overflow-x-auto sm:w-auto sm:flex-1" aria-label="Years">
            <a data-rmx-document href={index} class="chip shrink-0" aria-current={from ? undefined : 'page'}>
              Latest
            </a>
            {years.map((year) => (
              <a
                key={year}
                data-rmx-document
                href={`${index}?date=${year}-12-31`}
                class="chip shrink-0 tabular-nums"
                aria-current={from?.startsWith(`${year}-`) ? 'page' : undefined}
              >
                {year}
              </a>
            ))}
          </nav>
        </div>

        {page.rows.length === 0 ? (
          <EmptyState title="Nothing before this date">Your history starts on {formatDay(range?.min)}.</EmptyState>
        ) : (
          <div class="card px-4 py-2 sm:px-6">
            <HistoryFeed
              pageUrl={routes.history.page.href()}
              initial={page}
              timeZone={timeZone}
              from={from}
              cookieName={TIME_ZONE_COOKIE}
            />
          </div>
        )}
      </AppShell>
    )
  }
}
