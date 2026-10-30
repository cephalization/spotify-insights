import { completeAuth, finishExternalAuth, startExternalAuth } from 'remix/auth'
import { redirect } from 'remix/response/redirect'
import { createController } from 'remix/router'

import { env } from '../../env.ts'
import { pickImage } from '../../lib/spotify/client.ts'
import { spotifyProvider } from '../../lib/spotify/provider.ts'
import { syncUser } from '../../lib/sync.ts'
import { upsertUser } from '../../lib/users.ts'
import { routes } from '../../routes.ts'

export default createController(routes.auth, {
  actions: {
    login(context) {
      if (!env.spotify) {
        return redirect(`${routes.home.href()}?error=${encodeURIComponent('Add your Spotify app credentials first (see the checklist below).')}`)
      }
      return startExternalAuth(spotifyProvider, context, {
        returnTo: context.url.searchParams.get('returnTo'),
      })
    },

    async callback(context) {
      let finished
      try {
        finished = await finishExternalAuth(spotifyProvider, context)
      } catch (error) {
        let message = error instanceof Error ? error.message : 'Spotify login failed'
        return redirect(`${routes.home.href()}?error=${encodeURIComponent(message)}`)
      }

      let { result, returnTo } = finished
      await upsertUser(
        {
          id: result.profile.id,
          displayName: result.profile.display_name,
          imageUrl: pickImage(result.profile.images, 64),
        },
        result.tokens,
      )

      let session = completeAuth(context)
      session.set('auth', { userId: result.profile.id })

      // Kick off a first sync in the background so the dashboard has something to show.
      void syncUser(result.profile.id).catch((error) => console.error('Initial sync failed', error))

      return redirect(returnTo ?? routes.dashboard.index.href())
    },

    logout(context) {
      context.session.unset('auth')
      context.session.regenerateId(true)
      return redirect(routes.home.href(), 303)
    },
  },
})
