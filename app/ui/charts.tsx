import type { Handle } from 'remix/component'

import { formatBucket, type Bucket } from '../lib/range.ts'
import type { SortBy, TimelinePoint, TopItem } from '../lib/stats.ts'
import { formatDuration, formatMinutes, formatNumber, spotifyHref } from './format.ts'
import { QueueButton } from './public/queue-button.tsx'

// Charts are plain server-rendered SVG/HTML: no client JS, instant first paint, and they print fine.

export function TimelineChart(handle: Handle<{ points: TimelinePoint[]; bucket: Bucket }>) {
  return () => {
    let { points, bucket } = handle.props
    let max = Math.max(1, ...points.map((point) => point.ms))
    let width = 1000
    let height = 220
    let gap = points.length > 120 ? 0 : points.length > 60 ? 1 : 3
    let barWidth = Math.max(1, (width - gap * (points.length - 1)) / Math.max(points.length, 1))
    let tickEvery = Math.max(1, Math.ceil(points.length / 6))
    let gridLines = [0.25, 0.5, 0.75, 1]

    return (
      <figure class="relative">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          class="h-56 w-full overflow-visible"
          role="img"
          aria-label={`Listening time per ${bucket}`}
        >
          <defs>
            <linearGradient id="bar" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stop-color="var(--color-brand-400)" />
              <stop offset="100%" stop-color="var(--color-brand-600)" stop-opacity="0.55" />
            </linearGradient>
          </defs>
          {gridLines.map((line) => (
            <line
              key={line}
              x1="0"
              x2={width}
              y1={height - line * height}
              y2={height - line * height}
              stroke="white"
              stroke-opacity="0.06"
              vector-effect="non-scaling-stroke"
            />
          ))}
          {points.map((point, index) => {
            let barHeight = (point.ms / max) * height
            return (
              <g key={point.key} class="group">
                <rect
                  x={index * (barWidth + gap)}
                  y={0}
                  width={barWidth + gap}
                  height={height}
                  fill="transparent"
                />
                <rect
                  x={index * (barWidth + gap)}
                  y={height - barHeight}
                  width={barWidth}
                  height={Math.max(barHeight, point.ms > 0 ? 2 : 0)}
                  rx={barWidth > 6 ? 3 : 0}
                  fill="url(#bar)"
                  class="transition-opacity group-hover:opacity-70"
                />
                <title>{`${formatBucket(point.key, bucket)}: ${formatDuration(point.ms)} · ${point.plays} plays`}</title>
              </g>
            )
          })}
        </svg>
        <figcaption class="mt-2 flex justify-between text-[11px] text-ink-500 tabular-nums">
          {points
            .filter((_, index) => index % tickEvery === 0)
            .map((point) => (
              <span key={point.key}>{formatBucket(point.key, bucket)}</span>
            ))}
        </figcaption>
        <span class="absolute top-0 right-0 text-[11px] text-ink-500">{formatDuration(max)} peak</span>
      </figure>
    )
  }
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export function Heatmap(handle: Handle<{ grid: number[][] }>) {
  return () => {
    let { grid } = handle.props
    let max = Math.max(1, ...grid.flat())
    return (
      <div class="overflow-x-auto">
        <div class="grid min-w-[36rem] grid-cols-[2.5rem_repeat(24,minmax(0,1fr))] gap-[3px] text-[10px] text-ink-500">
          <span />
          {Array.from({ length: 24 }, (_, hour) => (
            <span key={hour} class="text-center tabular-nums">
              {hour % 3 === 0 ? (hour === 0 ? '12a' : hour < 12 ? `${hour}a` : hour === 12 ? '12p' : `${hour - 12}p`) : ''}
            </span>
          ))}
          {grid.map((row, day) => [
            <span key={`label-${day}`} class="self-center">
              {DAYS[day]}
            </span>,
            ...row.map((ms, hour) => (
              <span
                key={`${day}-${hour}`}
                title={`${DAYS[day]} ${hour}:00 · ${formatDuration(ms)}`}
                class="aspect-square rounded-[4px] bg-brand-400"
                style={{ opacity: ms === 0 ? 0.05 : 0.15 + (ms / max) * 0.85 }}
              />
            )),
          ])}
        </div>
      </div>
    )
  }
}

export function RankList(
  handle: Handle<{
    items: TopItem[]
    sort: SortBy
    empty?: string
    showImage?: boolean
    limit?: number
    /** Internal link for the item's name (defaults to opening it on Spotify). */
    hrefFor?: (item: TopItem) => string | null
    /** Link for the subtitle, e.g. the artist of a track. */
    subtitleHrefFor?: (item: TopItem) => string | null
    /** Spotify search for items without a URI. Defaults to the name and subtitle. */
    searchFor?: (item: TopItem) => string
    roundImages?: boolean
  }>,
) {
  return () => {
    let { items, sort, empty, showImage = true, limit = 10, hrefFor, subtitleHrefFor, searchFor, roundImages } = handle.props
    if (items.length === 0) {
      return <p class="py-8 text-center text-sm text-ink-500">{empty ?? 'Nothing here for this range yet.'}</p>
    }
    let visible = items.slice(0, limit)
    let max = Math.max(1, ...visible.map((item) => (sort === 'plays' ? item.plays : item.ms)))

    return (
      <ol class="divide-y divide-white/5">
        {visible.map((item, index) => {
          let value = sort === 'plays' ? item.plays : item.ms
          let internal = hrefFor?.(item) ?? null
          let url = internal ?? spotifyHref(item.uri, searchFor?.(item) ?? [item.name, item.subtitle].filter(Boolean).join(' '))
          let subtitleHref = subtitleHrefFor?.(item) ?? null
          return (
            <li key={item.key} class="group relative flex items-center gap-3 py-2.5 animate-rise" style={{ animationDelay: `${index * 25}ms` }}>
              <span class="w-6 shrink-0 text-right text-sm font-semibold text-ink-500 tabular-nums">{index + 1}</span>
              {showImage ? (
                item.imageUrl ? (
                  <img
                    src={item.imageUrl}
                    alt=""
                    loading="lazy"
                    class={`size-10 shrink-0 object-cover ${roundImages ? 'rounded-full' : 'rounded-md'}`}
                  />
                ) : (
                  <span class={`grid size-10 shrink-0 place-items-center bg-ink-800 text-ink-500 ${roundImages ? 'rounded-full' : 'rounded-md'}`}>
                    ♪
                  </span>
                )
              ) : null}
              <div class="min-w-0 flex-1">
                <div class="flex items-baseline gap-2">
                  <a
                    href={url}
                    target={internal ? undefined : '_blank'}
                    rel={internal ? undefined : 'noreferrer'}
                    class="truncate text-sm font-medium hover:text-brand-300 hover:underline"
                  >
                    {item.name}
                  </a>
                </div>
                {item.subtitle ? (
                  subtitleHref ? (
                    <a
                      href={subtitleHref}
                      target={subtitleHref.startsWith('http') ? '_blank' : undefined}
                      rel={subtitleHref.startsWith('http') ? 'noreferrer' : undefined}
                      class="block truncate text-xs text-ink-400 hover:text-ink-50 hover:underline"
                    >
                      {item.subtitle}
                    </a>
                  ) : (
                    <p class="truncate text-xs text-ink-400">{item.subtitle}</p>
                  )
                ) : null}
                <div class="mt-1.5 h-1 overflow-hidden rounded-full bg-white/5">
                  <div
                    class="h-full rounded-full bg-gradient-to-r from-brand-600 to-brand-400"
                    style={{ width: `${(value / max) * 100}%` }}
                  />
                </div>
              </div>
              <QueueButton uri={item.uri} name={item.name} />
              <div class="w-20 shrink-0 text-right tabular-nums">
                <p class="text-sm font-semibold">{sort === 'plays' ? formatNumber(item.plays) : formatDuration(item.ms)}</p>
                <p class="text-xs text-ink-500">{sort === 'plays' ? `${formatMinutes(item.ms)} min` : `${formatNumber(item.plays)} plays`}</p>
              </div>
            </li>
          )
        })}
      </ol>
    )
  }
}

export function StatCard(handle: Handle<{ label: string; value: string; detail?: string }>) {
  return () => (
    <div class="card min-w-0 p-5">
      <p class="eyebrow">{handle.props.label}</p>
      <p class="mt-2 font-display text-3xl font-bold tracking-tight tabular-nums">{handle.props.value}</p>
      {handle.props.detail ? <p class="mt-1 text-xs text-ink-400">{handle.props.detail}</p> : null}
    </div>
  )
}
