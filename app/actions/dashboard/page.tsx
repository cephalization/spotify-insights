import type { Handle, RemixNode } from 'remix/component'

import type { DataCoverage } from '../../lib/plays.ts'
import { RANGE_PRESETS, rangeParams, type DateRange } from '../../lib/range.ts'
import type { SortBy, TimelinePoint, TopItem, Totals } from '../../lib/stats.ts'
import { encodeSource } from '../../lib/transfer/sources.ts'
import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { Heatmap, RankList, StatCard, TimelineChart } from '../../ui/charts.tsx'
import { CreatePlaylistButton } from '../../ui/create-playlist.tsx'
import { formatDate, formatDuration, formatNumber } from '../../ui/format.ts'
import { AppShell, EmptyState, Notice } from '../../ui/layout.tsx'
import { RangePicker } from '../../ui/public/range-picker.tsx'

interface DashboardProps {
  user: User
  coverage: DataCoverage
  range: DateRange
  sort: SortBy
  totals: Totals
  timeline: TimelinePoint[]
  heatmap: number[][]
  tracks: TopItem[]
  artists: TopItem[]
  albums: TopItem[]
  playlists: TopItem[]
  attribution: { synced: number; total: number }
}

/** Tracks and albums carry the (primary) artist name as their subtitle. */
function artistHref(item: TopItem) {
  let name = item.subtitle?.split(', ')[0]
  return name ? routes.explore.artist.href({ name }) : null
}

function Panel(handle: Handle<{ title: string; description?: string; action?: RemixNode; children?: RemixNode; class?: string }>) {
  return () => (
    <section class={`card min-w-0 p-5 sm:p-6 ${handle.props.class ?? ''}`}>
      <div class="mb-4 flex items-start justify-between gap-4">
        <div>
          <h2 class="font-semibold">{handle.props.title}</h2>
          {handle.props.description ? <p class="mt-0.5 text-xs text-ink-400">{handle.props.description}</p> : null}
        </div>
        {handle.props.action}
      </div>
      {handle.props.children}
    </section>
  )
}

export function DashboardPage(handle: Handle<DashboardProps>) {
  return () => {
    let { user, coverage, range, sort, totals, timeline, heatmap, tracks, artists, albums, playlists, attribution } =
      handle.props
    let dashboardHref = routes.dashboard.index.href()
    let current = rangeParams(range)
    let sortHref = (value: SortBy) => `${dashboardHref}?${new URLSearchParams({ ...current, sort: value })}`
    let days = Math.max(1, Math.round((range.to - range.from) / 86_400_000))

    let actions = (
      <div class="flex flex-wrap items-center gap-3">
        <RangePicker
          basePath={dashboardHref}
          presets={Object.entries(RANGE_PRESETS).map(([value, label]) => ({ value, label }))}
          preset={range.preset}
          fromDate={range.fromDate}
          toDate={range.toDate}
          keep={sort === 'time' ? { sort } : {}}
        />
        <div class="flex gap-1 rounded-full border border-white/10 bg-white/[0.03] p-1" role="group" aria-label="Rank by">
          <a href={sortHref('plays')} class="chip" aria-current={sort === 'plays' ? 'page' : undefined}>
            Plays
          </a>
          <a href={sortHref('time')} class="chip" aria-current={sort === 'time' ? 'page' : undefined}>
            Time
          </a>
        </div>
      </div>
    )

    if (coverage.total === 0) {
      return (
        <AppShell user={user} section="dashboard" title="Your listening">
          <EmptyState title="No listening data yet">
            <p>
              Syncing has started; recent plays will appear within a minute. For your full history, request your{' '}
              <strong>Extended streaming history</strong> from Spotify and import it on the{' '}
              <a class="text-brand-300 underline" href={routes.data.index.href()}>
                Data &amp; Sync
              </a>{' '}
              page.
            </p>
          </EmptyState>
        </AppShell>
      )
    }

    let topSource = encodeSource({ kind: 'top', range: range.preset, from: range.fromDate, to: range.toDate, limit: 50 })

    return (
      <AppShell user={user} section="dashboard" title="Your listening" actions={actions}>
        <p class="-mt-5 mb-6 text-sm text-ink-400">
          {range.preset === 'custom' || range.preset === 'all'
            ? range.label
            : `${range.label} · ${formatDate(range.from, user.timeZone)} – ${formatDate(range.to - 1, user.timeZone)}`}
        </p>

        <div class="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard
            label="Listening time"
            value={formatDuration(totals.ms)}
            detail={`${formatDuration(totals.ms / days)} per day on average`}
          />
          <StatCard label="Plays" value={formatNumber(totals.plays)} detail="Streams of 30 seconds or more" />
          <StatCard
            label="Tracks · Artists"
            value={`${formatNumber(totals.tracks)} · ${formatNumber(totals.artists)}`}
            detail={`${formatNumber(totals.albums)} albums`}
          />
          <StatCard
            label="Active days"
            value={`${totals.activeDays}/${days}`}
            detail={totals.skipRate != null ? `${Math.round(totals.skipRate * 100)}% skip rate` : undefined}
          />
        </div>

        {/* Wide screens: the timeline and heatmap share a row. */}
        <div class="mt-4 grid gap-4 2xl:grid-cols-[3fr_2fr]">
          <Panel title="Listening over time" description={`Minutes per ${range.bucket}`}>
            <TimelineChart points={timeline} bucket={range.bucket} />
          </Panel>
          <Panel title="When you listen" description="Listening time by weekday and hour" class="flex flex-col">
            <div class="grid min-w-0 flex-1 content-center">
              <Heatmap grid={heatmap} />
            </div>
          </Panel>
        </div>

        <div class="mt-4 grid gap-4 lg:grid-cols-2 3xl:grid-cols-4">
          <Panel
            title="Top tracks"
            action={
              <div class="flex shrink-0 items-center gap-3 text-xs">
                <a href={`${routes.transfer.index.href()}?source=${encodeURIComponent(topSource)}`} class="text-ink-400 hover:text-ink-50 hover:underline">
                  More
                </a>
                <CreatePlaylistButton
                  source={topSource}
                  label="Create top 50 playlist"
                  buttonClass="inline-flex items-center gap-1.5 font-medium text-brand-300 hover:underline disabled:opacity-60"
                />
              </div>
            }
          >
            <RankList items={tracks} sort={sort} subtitleHrefFor={artistHref} />
          </Panel>
          <Panel title="Top artists">
            <RankList items={artists} sort={sort} hrefFor={(item) => artistHref({ ...item, subtitle: item.name })} roundImages />
          </Panel>
          <Panel title="Top albums">
            <RankList items={albums} sort={sort} subtitleHrefFor={artistHref} />
          </Panel>
          <Panel title="Top playlists" description="Which playlist you were playing from">
            {attribution.synced < attribution.total ? (
              <div class="mb-3">
                <Notice tone="info">
                  Spotify's history export doesn't record the playlist a song was played from. Only plays captured by sync
                  ({formatNumber(attribution.synced)} of {formatNumber(attribution.total)} in this range) count here.
                </Notice>
              </div>
            ) : null}
            <RankList items={playlists} sort={sort} empty="No synced plays from playlists in this range yet." />
          </Panel>
        </div>


        <p class="mt-6 text-xs text-ink-500">
          Data covers {coverage.first ? formatDate(coverage.first, user.timeZone) : '—'} to {coverage.last ? formatDate(coverage.last, user.timeZone) : '—'}:{' '}
          {formatNumber(coverage.fromHistory)} plays from your export, {formatNumber(coverage.fromSync)} from sync.
        </p>
      </AppShell>
    )
  }
}
