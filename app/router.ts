import { compression } from 'remix/middleware/compression'
import { cop } from 'remix/middleware/cop'
import { logger } from 'remix/middleware/logger'
import { render } from 'remix/middleware/render'
import { staticFiles } from 'remix/middleware/static'
import { createRouter, type RouterContext } from 'remix/router'

import authController from './actions/auth/controller.tsx'
import controller from './actions/controller.tsx'
import dashboardController from './actions/dashboard/controller.tsx'
import dataController from './actions/data/controller.tsx'
import historyController from './actions/history/controller.tsx'
import nowPlayingController from './actions/now-playing/controller.tsx'
import exploreController from './actions/explore/controller.tsx'
import rewindController from './actions/rewind/controller.tsx'
import transferController from './actions/transfer/controller.tsx'
import webController from './actions/web/controller.tsx'
import { assets } from './assets.ts'
import { isProduction } from './env.ts'
import { authMiddleware, sessionMiddleware } from './middleware/auth.ts'
import { routes } from './routes.ts'

export const router = createRouter({
  middleware: [
    logger(),
    compression(),
    staticFiles('./public', { index: false, cacheControl: isProduction ? 'public, max-age=3600' : 'no-cache' }),
    // Tokenless CSRF defense via Sec-Fetch-Site / Origin for every POST.
    cop(),
    sessionMiddleware(),
    authMiddleware(),
    render({ assets }),
  ],
})

export type AppContext = RouterContext<typeof router>

declare module 'remix' {
  interface RouterTypes {
    context: AppContext
  }
}

router.map(routes, controller)
router.map(routes.auth, authController)
router.map(routes.dashboard, dashboardController)
router.map(routes.rewind, rewindController)
router.map(routes.history, historyController)
router.map(routes.nowPlaying, nowPlayingController)
router.map(routes.explore, exploreController)
router.map(routes.web, webController)
router.map(routes.data, dataController)
router.map(routes.transfer, transferController)
