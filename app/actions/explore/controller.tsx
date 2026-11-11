import { createController } from 'remix/router'

import { getArtistProfile } from '../../lib/artist.ts'
import { getForgottenFavorites, getOnThisDay } from '../../lib/rediscover.ts'
import { requireUser } from '../../middleware/auth.ts'
import { routes } from '../../routes.ts'
import { EmptyState, AppShell } from '../../ui/layout.tsx'
import { ArtistPage } from './artist-page.tsx'
import { RediscoverPage } from './rediscover-page.tsx'

export default createController(routes.explore, {
  middleware: [requireUser()],
  actions: {
    rediscover(context) {
      let user = context.auth.identity
      let today = Temporal.Now.plainDateISO(user.timeZone)
      return context.render(
        <RediscoverPage
          user={user}
          forgotten={getForgottenFavorites(user.id)}
          onThisDay={getOnThisDay(user.id, today)}
          today={today.toString()}
        />,
      )
    },

    artist(context) {
      let user = context.auth.identity
      let name = context.params.name
      let artist = getArtistProfile(user.id, name)
      if (!artist) {
        return context.render(
          <AppShell user={user} section="dashboard" title={name}>
            <EmptyState title="No plays for this artist">They don't appear anywhere in your listening history.</EmptyState>
          </AppShell>,
          { status: 404 },
        )
      }
      return context.render(<ArtistPage user={user} artist={artist} />)
    },
  },
})
