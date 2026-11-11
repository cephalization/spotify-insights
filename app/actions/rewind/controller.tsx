import { redirect } from 'remix/response/redirect'
import { createController } from 'remix/router'

import { getRewind, getYears } from '../../lib/rewind.ts'
import { requireUser } from '../../middleware/auth.ts'
import { routes } from '../../routes.ts'
import { RewindPage } from './page.tsx'

export default createController(routes.rewind, {
  middleware: [requireUser()],
  actions: {
    index(context) {
      let user = context.auth.identity
      let years = getYears(user.id)
      if (years.length === 0) return context.render(<RewindPage user={user} years={years} rewind={null} year={Temporal.Now.plainDateISO(user.timeZone).year} />)

      // Default to the most recent complete year once it has enough listening, else the current one.
      let today = Temporal.Now.plainDateISO(user.timeZone)
      let currentYear = today.year
      let last = years.at(-1)!
      let previous = years.find((entry) => entry.year === currentYear - 1)
      let year = last.year === currentYear && previous && today.month < 12 ? previous.year : last.year
      return redirect(routes.rewind.year.href({ year: String(year) }))
    },

    year(context) {
      let user = context.auth.identity
      let year = Number(context.params.year)
      if (!Number.isInteger(year)) return new Response('Not found', { status: 404 })
      let years = getYears(user.id)
      let rewind = getRewind(user.id, year)
      return context.render(<RewindPage user={user} years={years} rewind={rewind} year={year} />, {
        status: rewind || years.length === 0 ? 200 : 404,
      })
    },
  },
})
