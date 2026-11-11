import { redirect } from 'remix/response/redirect'
import { createController } from 'remix/router'

import { env } from '../../env.ts'
import { requireUser } from '../../middleware/auth.ts'
import { getCoverage } from '../../lib/plays.ts'
import { resolveRange } from '../../lib/range.ts'
import { createSpotifyClient, SpotifyAuthError } from '../../lib/spotify/client.ts'
import type { TimeRange } from '../../lib/spotify/types.ts'
import {
  getHeatmap,
  getPlaylistAttributionCoverage,
  getTimeline,
  getTopAlbums,
  getTopArtists,
  getTopPlaylists,
  getTopTracks,
  getTotals,
  type SortBy,
} from '../../lib/stats.ts'
import { routes } from '../../routes.ts'
import { DashboardPage } from './page.tsx'
import { SpotifyTopPage, TIME_RANGES } from './spotify-top-page.tsx'

export default createController(routes.dashboard, {
  middleware: [requireUser()],
  actions: {
    index(context) {
      let user = context.auth.identity
      let coverage = getCoverage(user.id)
      let range = resolveRange(context.url.searchParams, coverage, { timeZone: user.timeZone })
      let sort: SortBy = context.url.searchParams.get('sort') === 'time' ? 'time' : 'plays'

      return context.render(
        <DashboardPage
          user={user}
          coverage={coverage}
          range={range}
          sort={sort}
          totals={getTotals(user.id, range)}
          timeline={getTimeline(user.id, range)}
          heatmap={getHeatmap(user.id, range)}
          tracks={getTopTracks(user.id, range, sort)}
          artists={getTopArtists(user.id, range, sort)}
          albums={getTopAlbums(user.id, range, sort)}
          playlists={getTopPlaylists(user.id, range, sort)}
          attribution={getPlaylistAttributionCoverage(user.id, range)}
        />,
      )
    },

    async spotifyTop(context) {
      let user = context.auth.identity
      let param = context.url.searchParams.get('window')
      let timeRange: TimeRange = TIME_RANGES.some((option) => option.value === param) ? (param as TimeRange) : 'short_term'
      let client = createSpotifyClient(user.id)

      try {
        let [tracks, artists] = await Promise.all([client.topTracks(timeRange), client.topArtists(timeRange)])
        return context.render(<SpotifyTopPage user={user} timeRange={timeRange} tracks={tracks} artists={artists} />)
      } catch (error) {
        return context.render(
          <SpotifyTopPage
            user={user}
            timeRange={timeRange}
            tracks={[]}
            artists={[]}
            error={(error as Error).message}
            reconnect={error instanceof SpotifyAuthError && !env.demoUser}
          />,
          { status: 502 },
        )
      }
    },
  },
})
