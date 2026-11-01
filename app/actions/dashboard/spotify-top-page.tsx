import type { Handle } from 'remix/component'

import { pickImage } from '../../lib/spotify/client.ts'
import type { SpotifyArtist, SpotifyTrack, TimeRange } from '../../lib/spotify/types.ts'
import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { AppShell, Notice } from '../../ui/layout.tsx'
import { SpotifyLink } from '../../ui/spotify-link.tsx'

export const TIME_RANGES: { value: TimeRange; label: string }[] = [
  { value: 'short_term', label: '~4 weeks' },
  { value: 'medium_term', label: '~6 months' },
  { value: 'long_term', label: '~1 year' },
]

export function SpotifyTopPage(
  handle: Handle<{ user: User; timeRange: TimeRange; tracks: SpotifyTrack[]; artists: SpotifyArtist[]; error?: string; reconnect?: boolean }>,
) {
  return () => {
    let { user, timeRange, tracks, artists, error, reconnect } = handle.props
    let href = routes.dashboard.spotifyTop.href()

    let actions = (
      <div class="flex gap-1 rounded-full border border-white/10 bg-white/[0.03] p-1">
        {TIME_RANGES.map((option) => (
          <a
            key={option.value}
            href={`${href}?window=${option.value}`}
            class="chip"
            aria-current={option.value === timeRange ? 'page' : undefined}
          >
            {option.label}
          </a>
        ))}
      </div>
    )

    return (
      <AppShell user={user} section="spotify-top" title="Spotify's top lists" actions={actions}>
        <p class="-mt-5 mb-6 max-w-2xl text-sm text-ink-400">
          Spotify's own ranking from <code>/me/top</code>, which has only these three fixed windows. It weighs recency and
          affinity, so it won't match the plain play counts on the Insights page exactly.
        </p>
        {error ? (
          <div class="mb-6">
            <Notice tone="error">
              {error}
              {reconnect ? (
                <>
                  {' '}
                  <a data-rmx-document href={routes.auth.login.href()} class="font-semibold underline">
                    Reconnect Spotify
                  </a>
                </>
              ) : null}
            </Notice>
          </div>
        ) : null}

        <section class="mb-10">
          <h2 class="mb-4 font-semibold">Top artists</h2>
          <ol class="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 2xl:grid-cols-8">
            {artists.slice(0, 24).map((artist, index) => (
              <li key={artist.id} class="group animate-rise" style={{ animationDelay: `${index * 20}ms` }}>
                <a href={`https://open.spotify.com/artist/${artist.id}`} target="_blank" rel="noreferrer" class="block">
                  <div class="relative aspect-square overflow-hidden rounded-full bg-ink-800 ring-1 ring-white/10">
                    {pickImage(artist.images) ? (
                      <img
                        src={pickImage(artist.images)!}
                        alt=""
                        loading="lazy"
                        class="size-full object-cover transition duration-500 group-hover:scale-105"
                      />
                    ) : null}
                  </div>
                  <p class="mt-2 truncate text-center text-sm font-medium">
                    <span class="text-ink-500 tabular-nums">{index + 1}.</span> {artist.name}
                  </p>
                </a>
              </li>
            ))}
          </ol>
        </section>

        <section>
          <h2 class="mb-4 font-semibold">Top tracks</h2>
          <ol class="card divide-y divide-white/5 px-2 2xl:grid 2xl:grid-cols-2 2xl:gap-x-8 2xl:divide-y-0 2xl:px-4">
            {tracks.map((track, index) => (
              <li key={track.id} class="flex items-center gap-3 px-2 py-2.5">
                <span class="w-6 text-right text-sm font-semibold text-ink-500 tabular-nums">{index + 1}</span>
                {pickImage(track.album.images, 64) ? (
                  <img src={pickImage(track.album.images, 64)!} alt="" loading="lazy" class="size-10 rounded-md" />
                ) : null}
                <div class="min-w-0 flex-1">
                  <a
                    href={`https://open.spotify.com/track/${track.id}`}
                    target="_blank"
                    rel="noreferrer"
                    class="block truncate text-sm font-medium hover:text-brand-300 hover:underline"
                  >
                    {track.name}
                  </a>
                  <p class="truncate text-xs text-ink-400">
                    {track.artists.map((artist, artistIndex) => (
                      <>
                        {artistIndex > 0 ? ', ' : ''}
                        <SpotifyLink uri={artist.uri} query={artist.name}>
                          {artist.name}
                        </SpotifyLink>
                      </>
                    ))}{' '}
                    ·{' '}
                    <SpotifyLink uri={track.album.uri} query={`${track.album.name} ${track.artists[0]?.name ?? ''}`}>
                      {track.album.name}
                    </SpotifyLink>
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </section>
      </AppShell>
    )
  }
}
