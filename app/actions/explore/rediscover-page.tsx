import type { Handle } from 'remix/component'

import type { ForgottenTrack, OnThisDayYear } from '../../lib/rediscover.ts'
import { encodeSource } from '../../lib/transfer/sources.ts'
import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { formatDate, formatNumber, formatRelative } from '../../ui/format.ts'
import { CreatePlaylistButton } from '../../ui/create-playlist.tsx'
import { AppShell, EmptyState } from '../../ui/layout.tsx'
import { QueueButton } from '../../ui/public/queue-button.tsx'
import { SpotifyLink } from '../../ui/spotify-link.tsx'

function Art(handle: Handle<{ src: string | null; class?: string }>) {
  return () =>
    handle.props.src ? (
      <img src={handle.props.src} alt="" loading="lazy" class={`rounded-md object-cover ${handle.props.class ?? ''}`} />
    ) : (
      <span class={`grid place-items-center rounded-md bg-ink-800 text-ink-500 ${handle.props.class ?? ''}`}>♪</span>
    )
}

export function RediscoverPage(handle: Handle<{ user: User; forgotten: ForgottenTrack[]; onThisDay: OnThisDayYear[]; today: string }>) {
  return () => {
    let { user, forgotten, onThisDay, today } = handle.props
    let source = encodeSource({ kind: 'forgotten', limit: 50 })
    let todayLabel = Temporal.PlainDate.from(today).toLocaleString('en-US', { month: 'long', day: 'numeric' })

    return (
      <AppShell
        user={user}
        section="rediscover"
        title="Rediscover"
        actions={
          forgotten.length ? (
            <div class="flex flex-wrap items-center gap-3">
              <a href={`${routes.transfer.index.href()}?source=${encodeURIComponent(source)}`} class="text-sm text-ink-400 hover:text-ink-50 hover:underline">
                Download or transfer
              </a>
              <CreatePlaylistButton source={source} label="Create Forgotten Favorites playlist" />
            </div>
          ) : null
        }
      >
        <p class="-mt-5 mb-8 max-w-2xl text-sm text-ink-400">
          A long history knows things Spotify's recommendations don't: songs you played a lot and then drifted away from.
        </p>

        <div class="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
          <section class="card p-6">
            <h2 class="text-lg font-semibold">Forgotten favorites</h2>
            <p class="mt-1 mb-4 text-xs text-ink-400">8+ plays, nothing in the last 6 months</p>
            {forgotten.length === 0 ? (
              <p class="py-10 text-center text-sm text-ink-500">
                Nothing forgotten yet. This list fills in once your history goes back more than six months.
              </p>
            ) : (
              <ol class="divide-y divide-white/5">
                {forgotten.map((track, index) => {
                  return (
                    <li key={track.key} class="group flex items-center gap-3 py-2.5 animate-rise" style={{ animationDelay: `${Math.min(index, 20) * 25}ms` }}>
                      <Art src={track.imageUrl} class="size-11 shrink-0" />
                      <div class="min-w-0 flex-1">
                        <SpotifyLink
                          uri={track.uri}
                          query={`${track.name} ${track.artist}`}
                          class="block truncate text-sm font-medium hover:text-brand-300 hover:underline"
                        >
                          {track.name}
                        </SpotifyLink>
                        <a href={routes.explore.artist.href({ name: track.artist })} class="block truncate text-xs text-ink-400 hover:text-ink-50">
                          {track.artist}
                        </a>
                      </div>
                      <div class="text-right text-xs tabular-nums">
                        <p class="font-semibold text-ink-200">
                          {formatNumber(track.plays)} plays <span class="font-normal text-ink-500">· peak {track.peakYear}</span>
                        </p>
                        <p class="text-ink-500" title={formatDate(track.lastPlayed, user.timeZone)}>
                          last played {formatRelative(track.lastPlayed)}
                        </p>
                      </div>
                      <QueueButton uri={track.uri} name={track.name} />
                    </li>
                  )
                })}
              </ol>
            )}
          </section>

          <section class="card self-start p-6">
            <h2 class="text-lg font-semibold">On this day</h2>
            <p class="mt-1 mb-4 text-xs text-ink-400">What you were playing on {todayLabel} in past years</p>
            {onThisDay.length === 0 ? (
              <EmptyState title="Nothing on this date yet">Check back tomorrow.</EmptyState>
            ) : (
              <ol class="relative space-y-6 border-l border-white/10 pl-6">
                {onThisDay.map((entry) => (
                  <li key={entry.year} class="relative">
                    <span class="absolute top-1 -left-[1.95rem] size-3 rounded-full border-2 border-ink-900 bg-brand-400" />
                    <p class="font-display text-lg font-bold tabular-nums">
                      {entry.year}{' '}
                      <span class="text-xs font-normal text-ink-500">· {Math.round(entry.ms / 60_000)} min</span>
                    </p>
                    <ul class="mt-2 space-y-2">
                      {entry.tracks.map((track) => (
                        <li key={`${track.name}-${track.artist}`} class="group flex items-center gap-2.5">
                          <Art src={track.imageUrl} class="size-8 shrink-0" />
                          <div class="min-w-0 text-sm">
                            <SpotifyLink
                              uri={track.uri}
                              query={`${track.name} ${track.artist}`}
                              class="block truncate hover:text-brand-300 hover:underline"
                            >
                              {track.name}
                            </SpotifyLink>
                            <p class="truncate text-xs text-ink-500">
                              <a href={routes.explore.artist.href({ name: track.artist })} class="hover:text-ink-50 hover:underline">
                                {track.artist}
                              </a>
                              {track.plays > 1 ? ` · ${track.plays}×` : ''}
                            </p>
                          </div>
                          <QueueButton uri={track.uri} name={track.name} class="ml-auto" />
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </AppShell>
    )
  }
}
