import type { Handle } from 'remix/component'

import type { ArtistProfile } from '../../lib/artist.ts'
import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { RankList, StatCard, TimelineChart } from '../../ui/charts.tsx'
import { formatDate, formatDuration, formatNumber, formatRelative, spotifyHref, yearOf } from '../../ui/format.ts'
import { AppShell } from '../../ui/layout.tsx'
import { SpotifyLink } from '../../ui/spotify-link.tsx'

export function ArtistPage(handle: Handle<{ user: User; artist: ArtistProfile }>) {
  return () => {
    let { user, artist } = handle.props
    let withArtist = (item: { name: string }) => `${item.name} ${artist.name}`

    return (
      <AppShell user={user} section="dashboard" title={artist.name}>
        <section class="relative -mt-4 mb-6 overflow-hidden rounded-3xl border border-white/10">
          {artist.imageUrl ? (
            <img src={artist.imageUrl} alt="" class="absolute inset-0 size-full scale-110 object-cover opacity-40 blur-2xl" />
          ) : null}
          <div class="relative flex flex-wrap items-center gap-8 bg-gradient-to-r from-ink-950/80 to-ink-950/30 p-8">
            {artist.imageUrl ? (
              <img src={artist.imageUrl} alt="" class="size-40 rounded-full object-cover shadow-2xl ring-4 ring-white/10" />
            ) : (
              <div class="grid size-40 place-items-center rounded-full bg-ink-800 text-5xl text-ink-500">♪</div>
            )}
            <div class="min-w-0 flex-1">
              <p class="eyebrow">#{artist.rank} all-time</p>
              <p class="mt-2 text-lg text-ink-200">
                First played {formatDate(artist.firstPlayed, user.timeZone)} with “
                <SpotifyLink uri={artist.firstTrackUri} query={`${artist.firstTrack} ${artist.name}`} class="underline decoration-white/30 hover:text-brand-300">
                  {artist.firstTrack}
                </SpotifyLink>
                ” · last played {formatRelative(artist.lastPlayed)}
              </p>
              {artist.genres.length ? (
                <ul class="mt-3 flex flex-wrap gap-1.5">
                  {artist.genres.slice(0, 5).map((genre) => (
                    <li key={genre} class="rounded-full bg-white/10 px-2.5 py-1 text-xs capitalize">
                      {genre}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div class="mt-4 flex flex-wrap gap-2">
                <a href={spotifyHref(artist.uri, artist.name)} target="_blank" rel="noreferrer" class="btn-ghost">
                  Open in Spotify ↗
                </a>
                <a href={`${routes.web.index.href()}?artist=${encodeURIComponent(artist.name)}`} class="btn-ghost">
                  See their connections
                </a>
              </div>
            </div>
          </div>
        </section>

        <div class="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard label="Listening time" value={formatDuration(artist.ms)} />
          <StatCard label="Plays" value={formatNumber(artist.plays)} />
          <StatCard label="Different tracks" value={formatNumber(artist.tracks)} />
          <StatCard
            label="Together for"
            value={`${Math.max(1, Math.round((artist.lastPlayed - artist.firstPlayed) / (365.25 * 86_400_000)))} yr`}
            detail={`since ${yearOf(artist.firstPlayed, user.timeZone)}`}
          />
        </div>

        {artist.months.length > 1 ? (
          <section class="card mt-4 p-6">
            <h2 class="mb-4 font-semibold">Your history with {artist.name}</h2>
            <TimelineChart points={artist.months.map((month) => ({ ...month, plays: 0 }))} bucket="month" />
          </section>
        ) : null}

        <div class="mt-4 grid gap-4 lg:grid-cols-2">
          <section class="card min-w-0 p-6">
            <h2 class="mb-2 font-semibold">Most played</h2>
            <RankList
              items={artist.topTracks}
              sort="plays"
              limit={15}
              searchFor={withArtist}
              subtitleHrefFor={(item) => (item.subtitle ? spotifyHref(item.subtitleUri, `${item.subtitle} ${artist.name}`) : null)}
            />
          </section>
          <section class="card min-w-0 self-start p-6">
            <h2 class="mb-2 font-semibold">Albums</h2>
            <RankList items={artist.topAlbums} sort="plays" searchFor={withArtist} />
          </section>
        </div>

        <p class="mt-6 text-sm">
          <a href={routes.dashboard.index.href()} class="text-ink-400 underline hover:text-ink-50">
            ← Back to Insights
          </a>
        </p>
      </AppShell>
    )
  }
}
