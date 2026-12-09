import type { Handle, RemixNode } from 'remix/component'

import type { Rewind, YearSummary } from '../../lib/rewind.ts'
import type { TopItem } from '../../lib/stats.ts'
import { encodeSource } from '../../lib/transfer/sources.ts'
import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { formatDuration, formatMinutes, formatNumber } from '../../ui/format.ts'
import { CreatePlaylistButton } from '../../ui/create-playlist.tsx'
import { AppShell, EmptyState } from '../../ui/layout.tsx'
import { QueueButton } from '../../ui/public/queue-button.tsx'
import { SpotifyLink } from '../../ui/spotify-link.tsx'

const artistHref = (name: string) => routes.explore.artist.href({ name })

function formatDay(day: string) {
  return Temporal.PlainDate.from(day).toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
}

function formatHour(hour: number) {
  return hour === 0 ? 'midnight' : hour === 12 ? 'noon' : hour < 12 ? `${hour}am` : `${hour - 12}pm`
}

function Fact(handle: Handle<{ label: string; value: RemixNode; detail?: RemixNode; tone?: 'brand' | 'accent' | 'plain' }>) {
  return () => {
    let tone = handle.props.tone ?? 'plain'
    let accent = {
      brand: 'from-brand-500/15 to-transparent',
      accent: 'from-accent-500/20 to-transparent',
      plain: 'from-white/[0.03] to-transparent',
    }[tone]
    return (
      <div class={`card bg-gradient-to-br ${accent} p-5`}>
        <p class="eyebrow">{handle.props.label}</p>
        <p class="mt-2 text-xl font-bold tracking-tight text-balance">{handle.props.value}</p>
        {handle.props.detail ? <p class="mt-1 text-sm text-ink-400">{handle.props.detail}</p> : null}
      </div>
    )
  }
}

function Cover(handle: Handle<{ src: string | null; round?: boolean; class?: string }>) {
  return () => {
    let shape = handle.props.round ? 'rounded-full' : 'rounded-2xl'
    return handle.props.src ? (
      <img src={handle.props.src} alt="" class={`aspect-square object-cover shadow-2xl shadow-black/40 ${shape} ${handle.props.class ?? ''}`} />
    ) : (
      <div class={`grid aspect-square place-items-center bg-gradient-to-br from-ink-700 to-ink-850 text-4xl text-ink-500 ${shape} ${handle.props.class ?? ''}`}>
        ♪
      </div>
    )
  }
}

function Ranked(handle: Handle<{ title: string; items: TopItem[]; round?: boolean; href?: (item: TopItem) => string }>) {
  return () => (
    <section class="card p-6">
      <h2 class="eyebrow mb-4">{handle.props.title}</h2>
      <ol class="space-y-3">
        {handle.props.items.map((item, index) => {
          let href = handle.props.href?.(item)
          return (
            <li key={item.key} class="group flex items-center gap-4 animate-rise" style={{ animationDelay: `${index * 60}ms` }}>
              <span class={`w-7 text-right font-display text-2xl font-black tabular-nums ${index === 0 ? 'text-brand-400' : 'text-ink-500'}`}>
                {index + 1}
              </span>
              <Cover src={item.imageUrl} round={handle.props.round} class="size-12 !rounded-lg" />
              <div class="min-w-0 flex-1">
                {href ? (
                  <a href={href} class="block truncate font-semibold hover:text-brand-300">
                    {item.name}
                  </a>
                ) : (
                  <SpotifyLink
                    uri={item.uri}
                    query={`${item.name} ${item.subtitle ?? ''}`}
                    class="block truncate font-semibold hover:text-brand-300"
                  >
                    {item.name}
                  </SpotifyLink>
                )}
                <p class="truncate text-xs text-ink-400">
                  {item.subtitle && !handle.props.round ? (
                    <>
                      <a href={artistHref(item.subtitle)} class="hover:text-ink-50 hover:underline">
                        {item.subtitle}
                      </a>
                      {' · '}
                    </>
                  ) : null}
                  {formatNumber(item.plays)} plays · {formatDuration(item.ms)}
                </p>
              </div>
              <QueueButton uri={item.uri} name={item.name} />
            </li>
          )
        })}
      </ol>
    </section>
  )
}

export function RewindPage(handle: Handle<{ user: User; years: YearSummary[]; rewind: Rewind | null; year: number }>) {
  return () => {
    let { user, years, rewind, year } = handle.props

    let picker = (
      <nav class="flex flex-wrap gap-1 rounded-full border border-white/10 bg-white/[0.03] p-1" aria-label="Year">
        {years.map((entry) => (
          <a
            key={entry.year}
            href={routes.rewind.year.href({ year: String(entry.year) })}
            class="chip tabular-nums"
            aria-current={entry.year === year ? 'page' : undefined}
          >
            {entry.year}
          </a>
        ))}
      </nav>
    )

    if (!rewind) {
      return (
        <AppShell user={user} section="rewind" title="Rewind" actions={years.length ? picker : undefined}>
          <EmptyState title={years.length ? `No listening in ${year}` : 'Nothing to rewind yet'}>
            Import your Extended Streaming History on{' '}
            <a class="text-brand-300 underline" href={routes.data.index.href()}>
              Data &amp; Sync
            </a>{' '}
            and every year since you joined Spotify shows up here.
          </EmptyState>
        </AppShell>
      )
    }

    let { totals, topTracks, topArtists, topAlbums, discoveries, biggestDay, onRepeat, longestStreak, months, peakHour, mostSkipped, badges } =
      rewind
    let minutes = Math.round(totals.ms / 60_000)
    let change = rewind.previousYearMs ? (totals.ms - rewind.previousYearMs) / rewind.previousYearMs : null
    let maxMonth = Math.max(1, ...months.map((month) => month.ms))
    let topSong = topTracks[0]
    let topArtist = topArtists[0]
    let playlistSource = encodeSource({
      kind: 'top',
      range: 'custom',
      from: rewind.range.fromDate,
      to: rewind.range.toDate,
      limit: 100,
      title: `My Top 100 of ${year}`,
    })
    let partialYear = rewind.range.toDate > Temporal.Now.plainDateISO(handle.props.user.timeZone).toString()

    return (
      <AppShell user={user} section="rewind" title={`${year} Rewind`} actions={picker}>
        {/* Hero */}
        <section class="relative overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-brand-600/40 via-ink-900 to-accent-500/40 p-8 sm:p-12 animate-rise">
          <div class="pointer-events-none absolute -top-24 -right-24 size-96 rounded-full bg-accent-500/30 blur-3xl" />
          <div class="pointer-events-none absolute -bottom-32 -left-16 size-96 rounded-full bg-brand-500/25 blur-3xl" />
          <div class="relative grid items-end gap-8 lg:grid-cols-[1fr_auto]">
            <div>
              <p class="eyebrow text-ink-200">{partialYear ? `${year} so far` : `Your ${year}`}</p>
              <p class="mt-3 font-display text-6xl font-black tracking-tighter tabular-nums sm:text-8xl">{minutes.toLocaleString('en-US')}</p>
              <p class="mt-1 text-xl font-semibold text-ink-200">minutes of music</p>
              <p class="mt-4 max-w-xl text-ink-200">
                That's {(totals.ms / 86_400_000).toFixed(1)} days of listening across {formatNumber(totals.tracks)} tracks by{' '}
                {formatNumber(totals.artists)} artists.
                {change === null ? null : Math.abs(change) < 0.01 ? (
                  <> About the same as {year - 1}.</>
                ) : (
                  <>
                    {' '}
                    <span class={change >= 0 ? 'text-brand-300' : 'text-amber-200'}>
                      {change >= 0 ? '↑' : '↓'} {Math.abs(Math.round(change * 100))}%
                    </span>{' '}
                    vs {year - 1}.
                  </>
                )}
              </p>
              {badges.length ? (
                <ul class="mt-6 flex flex-wrap gap-2">
                  {badges.map((badge) => (
                    <li key={badge.title} class="rounded-full border border-white/15 bg-black/20 px-3 py-1.5 text-sm backdrop-blur" title={badge.detail}>
                      <span class="font-semibold">{badge.title}</span> <span class="text-ink-400">· {badge.detail}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            <div class="flex flex-col items-start gap-2 self-end lg:items-end">
              <CreatePlaylistButton source={playlistSource} label={`Create your ${year} top 100 playlist`} buttonClass="btn-primary px-5 py-3" />
              <a href={`${routes.transfer.index.href()}?source=${encodeURIComponent(playlistSource)}`} class="text-xs text-ink-200 hover:underline">
                Download or transfer instead
              </a>
            </div>
          </div>
        </section>

        {/* Number ones, then the top fives; all four share a row on very wide screens. */}
        <div class="mt-4 grid gap-4 md:grid-cols-2 3xl:grid-cols-4">
          {topSong ? (
            <section class="card flex items-center gap-6 p-6">
              <Cover src={topSong.imageUrl} class="w-32 sm:w-40" />
              <div class="min-w-0">
                <p class="eyebrow text-brand-400">Song of the year</p>
                <SpotifyLink
                  uri={topSong.uri}
                  query={`${topSong.name} ${topSong.subtitle ?? ''}`}
                  class="mt-2 block text-2xl font-bold tracking-tight text-balance hover:text-brand-300"
                >
                  {topSong.name}
                </SpotifyLink>
                {topSong.subtitle ? (
                  <a href={artistHref(topSong.subtitle)} class="text-ink-400 hover:text-ink-50">
                    {topSong.subtitle}
                  </a>
                ) : null}
                <p class="mt-3 text-sm text-ink-400">
                  {formatNumber(topSong.plays)} plays · {formatMinutes(topSong.ms)} minutes
                </p>
              </div>
            </section>
          ) : null}
          {topArtist ? (
            <section class="card flex items-center gap-6 p-6">
              <Cover src={topArtist.imageUrl} round class="w-32 sm:w-40" />
              <div class="min-w-0">
                <p class="eyebrow text-accent-400">Artist of the year</p>
                <a href={artistHref(topArtist.name)} class="mt-2 block text-2xl font-bold tracking-tight text-balance hover:text-accent-400">
                  {topArtist.name}
                </a>
                <p class="mt-3 text-sm text-ink-400">
                  {formatMinutes(topArtist.ms)} minutes · {Math.round((topArtist.ms / totals.ms) * 100)}% of your year
                </p>
              </div>
            </section>
          ) : null}
          <Ranked title="Top songs" items={topTracks} />
          <Ranked title="Top artists" items={topArtists} round href={(item) => artistHref(item.name)} />
        </div>

        {/* Moments */}
        <div class="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 3xl:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]">
          {biggestDay ? (
            <Fact
              tone="brand"
              label="Biggest day"
              value={formatDay(biggestDay.day)}
              detail={
                <>
                  {formatDuration(biggestDay.ms)} of music
                  {biggestDay.topTrack ? (
                    <>
                      , mostly “
                      <SpotifyLink uri={biggestDay.topTrackUri} query={`${biggestDay.topTrack} ${biggestDay.topArtist ?? ''}`} class="underline decoration-white/30 hover:text-brand-300">
                        {biggestDay.topTrack}
                      </SpotifyLink>
                      ” by{' '}
                      {biggestDay.topArtist ? (
                        <a href={artistHref(biggestDay.topArtist)} class="hover:text-ink-50 hover:underline">
                          {biggestDay.topArtist}
                        </a>
                      ) : null}
                    </>
                  ) : null}
                </>
              }
            />
          ) : null}
          {onRepeat ? (
            <Fact
              tone="accent"
              label="On repeat"
              value={
                <>
                  “
                  <SpotifyLink uri={onRepeat.uri} query={`${onRepeat.track} ${onRepeat.artist}`} class="hover:text-brand-300">
                    {onRepeat.track}
                  </SpotifyLink>
                  ” {onRepeat.plays}× in one day
                </>
              }
              detail={
                <>
                  <a href={artistHref(onRepeat.artist)} class="hover:text-ink-50 hover:underline">
                    {onRepeat.artist}
                  </a>{' '}
                  · {formatDay(onRepeat.day)}
                </>
              }
            />
          ) : null}
          {longestStreak ? (
            <Fact
              label="Longest streak"
              value={`${longestStreak.days} days in a row`}
              detail={`${formatDay(longestStreak.start)} → ${formatDay(longestStreak.end)}`}
            />
          ) : null}
          {peakHour !== null ? <Fact label="Prime time" value={`Around ${formatHour(peakHour)}`} detail="Your most-listened hour of the day" /> : null}
          <Fact
            label={rewind.isFirstYear ? 'Artists heard' : 'New artists'}
            value={formatNumber(discoveries.count)}
            detail={rewind.isFirstYear ? 'Your history starts this year, so everyone counts as new' : 'First heard this year'}
          />
          {mostSkipped ? (
            <Fact
              label="Love–hate"
              value={
                <>
                  “
                  <SpotifyLink uri={mostSkipped.uri} query={`${mostSkipped.track} ${mostSkipped.artist}`} class="hover:text-brand-300">
                    {mostSkipped.track}
                  </SpotifyLink>
                  ”
                </>
              }
              detail={`Skipped ${Math.round(mostSkipped.skipRate * 100)}% of ${mostSkipped.plays} plays, yet you kept coming back`}
            />
          ) : null}
        </div>

        {/* Month by month */}
        <section class="card mt-4 p-6">
          <h2 class="eyebrow mb-6">Month by month</h2>
          <div class="grid grid-cols-12 items-end gap-1.5 sm:gap-3">
            {months.map((month, index) => {
              let label = Temporal.PlainYearMonth.from(month.month).toLocaleString('en-US', { month: 'short', calendar: 'iso8601' })
              return (
                <div key={month.month} class="flex flex-col items-center gap-2" title={`${label}: ${formatDuration(month.ms)}${month.topArtist ? ` · ${month.topArtist}` : ''}`}>
                  <div class="flex h-40 w-full items-end">
                    <div
                      class="w-full rounded-t-md bg-gradient-to-t from-brand-600/70 to-brand-400 animate-rise"
                      style={{ height: `${Math.max(2, (month.ms / maxMonth) * 100)}%`, animationDelay: `${index * 40}ms` }}
                    />
                  </div>
                  <span class="text-xs font-semibold text-ink-200">{label}</span>
                  <span class="hidden h-8 w-full text-center text-[10px] leading-tight text-ink-500 [writing-mode:horizontal-tb] sm:line-clamp-2">
                    {month.topArtist ? (
                      <a href={artistHref(month.topArtist)} class="hover:text-ink-50 hover:underline">
                        {month.topArtist}
                      </a>
                    ) : null}
                  </span>
                </div>
              )
            })}
          </div>
        </section>

        {discoveries.top.length && !rewind.isFirstYear ? (
          <section class="card mt-4 p-6">
            <h2 class="eyebrow mb-4">Discoveries · artists you first heard in {year}</h2>
            <div class="flex flex-wrap gap-6">
              {discoveries.top.map((artist) => (
                <a key={artist.name} href={artistHref(artist.name)} class="group w-32 text-center sm:w-36">
                  <Cover src={artist.imageUrl} round class="w-full transition duration-500 group-hover:scale-[1.03]" />
                  <p class="mt-3 truncate text-sm font-semibold">{artist.name}</p>
                  <p class="text-xs text-ink-500">since {Temporal.PlainDate.from(artist.firstDay).toLocaleString('en-US', { month: 'short', day: 'numeric' })}</p>
                </a>
              ))}
            </div>
          </section>
        ) : null}

        {topAlbums.length ? (
          <section class="card mt-4 p-6">
            <h2 class="eyebrow mb-4">Albums on rotation</h2>
            <div class="grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-5 2xl:gap-8">
              {topAlbums.map((album) => (
                <div key={album.key}>
                  <Cover src={album.imageUrl} class="w-full" />
                  <SpotifyLink
                    uri={album.uri}
                    query={`${album.name} ${album.subtitle ?? ''}`}
                    class="mt-3 block truncate text-sm font-semibold hover:text-brand-300"
                  >
                    {album.name}
                  </SpotifyLink>
                  <p class="truncate text-xs text-ink-400">
                    {album.subtitle ? (
                      <a href={artistHref(album.subtitle)} class="hover:text-ink-50 hover:underline">
                        {album.subtitle}
                      </a>
                    ) : null}{' '}
                    · {formatNumber(album.plays)} plays
                  </p>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </AppShell>
    )
  }
}
