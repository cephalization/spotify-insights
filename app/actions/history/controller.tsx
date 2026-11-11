import { createController } from 'remix/router'

import { cursorForDate, getHistoryPage } from '../../lib/history.ts'
import { getCoverage } from '../../lib/plays.ts'
import { requireUser } from '../../middleware/auth.ts'
import { routes } from '../../routes.ts'
import { HistoryPage } from './page.tsx'

export default createController(routes.history, {
  middleware: [requireUser()],
  actions: {
    index(context) {
      let user = context.auth.identity
      let coverage = getCoverage(user.id)
      let date = context.url.searchParams.get('date')
      let cursor = cursorForDate(date)
      let zone = Temporal.Now.timeZoneId()
      let year = (ms: number | null) => (ms ? Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone).year : 0)
      let first = year(coverage.first)
      let last = year(coverage.last)
      let years = first ? Array.from({ length: last - first + 1 }, (_, i) => last - i) : []

      return context.render(
        <HistoryPage
          user={user}
          coverage={coverage}
          page={getHistoryPage(user.id, cursor)}
          from={cursor ? date : null}
          years={years}
        />,
      )
    },

    page(context) {
      let page = getHistoryPage(context.auth.identity.id, context.url.searchParams.get('cursor'))
      return Response.json(page, { headers: { 'cache-control': 'private, no-store' } })
    },
  },
})
