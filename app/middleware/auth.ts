import { createCookie } from 'remix/cookie'
import { auth, createSessionAuthScheme, requireAuth, type AuthScheme } from 'remix/middleware/auth'
import { session } from 'remix/middleware/session'
import { redirect } from 'remix/response/redirect'
import { createFsSessionStorage } from 'remix/session-storage/fs'
import { createMemorySessionStorage } from 'remix/session-storage/memory'

import { env, isProduction } from '../env.ts'
import { getUser, type User } from '../lib/users.ts'
import { routes } from '../routes.ts'

// Sessions hold only { userId } plus in-flight OAuth transactions; tokens live (encrypted) in SQLite.
// File-backed storage lets login rotate the session id and delete the old one.
const sessionCookie = createCookie('__insights', {
  secrets: [env.sessionSecret],
  httpOnly: true,
  sameSite: 'lax',
  secure: isProduction && env.appOrigin.startsWith('https:'),
  path: '/',
  maxAge: 60 * 60 * 24 * 30,
})

const sessionStorage =
  env.nodeEnv === 'test' ? createMemorySessionStorage() : createFsSessionStorage('data/sessions')

export function sessionMiddleware() {
  return session(sessionCookie, sessionStorage)
}

const demoScheme: AuthScheme<User> = {
  name: 'demo',
  authenticate() {
    let user = env.demoUser ? getUser(env.demoUser) : null
    return user ? { status: 'success', identity: user } : undefined
  },
}

export function authMiddleware() {
  return auth({
    schemes: [
      ...(env.demoUser ? [demoScheme] : []),
      createSessionAuthScheme<User, { userId: string }>({
        read(session) {
          return (session.get('auth') as { userId: string } | undefined) ?? null
        },
        verify(value) {
          return getUser(value.userId)
        },
        invalidate(session) {
          session.unset('auth')
        },
      }),
    ],
  })
}

/** Protects a controller: anonymous visitors go back to the landing page. */
export function requireUser() {
  return requireAuth<User>({
    onFailure(context) {
      let returnTo = context.url.pathname + context.url.search
      return redirect(`${routes.home.href()}?returnTo=${encodeURIComponent(returnTo)}`)
    },
  })
}
