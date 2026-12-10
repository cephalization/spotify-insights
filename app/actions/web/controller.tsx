import { createController } from 'remix/router'

import { DEFAULT_WEB_SIZE, getArtistWeb, WEB_SIZES } from '../../lib/artist-web.ts'
import { ensurePlaylistIndex } from '../../lib/playlist-index.ts'
import { requireUser } from '../../middleware/auth.ts'
import { routes } from '../../routes.ts'
import { ArtistWebPage } from './page.tsx'

export default createController(routes.web, {
  middleware: [requireUser()],
  actions: {
    index(context) {
      let user = context.auth.identity
      let requested = Number(context.url.searchParams.get('n'))
      let artist = context.url.searchParams.get('artist')
      let size = (WEB_SIZES as readonly number[]).includes(requested) ? requested : DEFAULT_WEB_SIZE
      let web = getArtistWeb(user.id, size)
      // Linked from an artist page: widen the web until it includes them, if it can.
      for (let wider of WEB_SIZES) {
        if (!artist || requested || wider <= size || web.nodes.some((node) => node.name === artist)) break
        size = wider
        web = getArtistWeb(user.id, size)
      }
      // The "your playlists" layer reads the playlist index; keep it fresh (background, never throws).
      void ensurePlaylistIndex(user.id)
      return context.render(<ArtistWebPage user={user} web={web} size={size} artist={artist} />)
    },
  },
})
