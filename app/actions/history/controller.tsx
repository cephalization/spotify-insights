import { createController } from 'remix/router'

import { cursorForDate, getHistoryPage } from '../../lib/history.ts'
import { validTimeZone } from '../../lib/timezone.ts'
import { getCoverage } from '../../lib/plays.ts'
import { requireUser } from '../../middleware/auth.ts'
import { routes } from '../../routes.ts'
import { HistoryPage } from './page.tsx'

export default createController(routes.history, {
  middleware: [requireUser()],
  actions: {
    index(context) {
      let user = context.auth.identity
      let timeZone = user.timeZone
      let coverage = getCoverage(user.id)
      let date = context.url.searchParams.get('date')
      let cursor = cursorForDate(date, timeZone)
      let local = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone).toPlainDate()
      let first = coverage.first ? local(coverage.first) : null
      let last = coverage.last ? local(coverage.last) : null
      let years = first && last ? Array.from({ length: last.year - first.year + 1 }, (_, i) => last.year - i) : []

      return context.render(
        <HistoryPage
          user={user}
          coverage={coverage}
          page={getHistoryPage(user.id, cursor, timeZone)}
          from={cursor ? date : null}
          years={years}
          timeZone={timeZone}
          range={first && last ? { min: first.toString(), max: last.toString() } : null}
        />,
      )
    },

    page(context) {
      let { searchParams } = context.url
      // The feed sends the browser's zone; it matches the stored one except right after a change.
      let timeZone = validTimeZone(searchParams.get('tz')) ?? context.auth.identity.timeZone
      // A feed re-rendered in the browser's zone starts over from the jump date, in that zone.
      let cursor = searchParams.get('cursor') ?? cursorForDate(searchParams.get('date'), timeZone)
      let page = getHistoryPage(context.auth.identity.id, cursor, timeZone)
      return Response.json({ ...page, timeZone }, { headers: { 'cache-control': 'private, no-store' } })
    },
  },
})
