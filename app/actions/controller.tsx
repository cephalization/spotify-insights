import { redirect } from 'remix/response/redirect'
import { createController } from 'remix/router'

import { assets } from '../assets.ts'
import { env } from '../env.ts'
import { routes } from '../routes.ts'
import { LandingPage } from './landing-page.tsx'

export default createController(routes, {
  actions: {
    async assets(context) {
      return (await assets.fetch(context.request)) ?? new Response('Not Found', { status: 404 })
    },
    home(context) {
      if (context.auth.ok) return redirect(routes.dashboard.index.href())
      return context.render(
        <LandingPage
          returnTo={context.url.searchParams.get('returnTo')}
          error={context.url.searchParams.get('error')}
          setup={{
            spotify: Boolean(env.spotify),
            appleMusic: Boolean(env.appleMusic),
            tidal: Boolean(env.tidal),
            youtube: Boolean(env.google),
          }}
        />,
      )
    },
  },
})
