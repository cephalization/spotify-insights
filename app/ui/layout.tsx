import type { Handle, RemixNode } from 'remix/component'

import { Document } from '../actions/document.tsx'
import { nextPollMs, peekNowPlaying } from '../lib/now-playing.ts'
import type { User } from '../lib/users.ts'
import { routes } from '../routes.ts'
import { NowPlayingBadge } from './public/now-playing.tsx'

export type Section = 'dashboard' | 'history' | 'rewind' | 'rediscover' | 'web' | 'spotify-top' | 'data' | 'transfer'

const NAV: { section: Section; label: string; href: string }[] = [
  { section: 'dashboard', label: 'Insights', href: routes.dashboard.index.href() },
  { section: 'history', label: 'History', href: routes.history.index.href() },
  { section: 'rewind', label: 'Rewind', href: routes.rewind.index.href() },
  { section: 'rediscover', label: 'Rediscover', href: routes.explore.rediscover.href() },
  { section: 'web', label: 'Artist Web', href: routes.web.index.href() },
  { section: 'spotify-top', label: "Spotify's Top", href: routes.dashboard.spotifyTop.href() },
  { section: 'data', label: 'Data & Sync', href: routes.data.index.href() },
  { section: 'transfer', label: 'Playlists', href: routes.transfer.index.href() },
]

export function Logo() {
  return () => (
    <span class="flex items-center gap-2.5 font-display text-base font-bold tracking-tight">
      <span class="grid size-8 place-items-center rounded-xl bg-gradient-to-br from-brand-400 to-accent-500 text-ink-950 shadow-lg shadow-brand-500/20">
        <svg viewBox="0 0 24 24" class="size-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
          <path d="M4 18V12M9 18V6M14 18v-9M19 18v-4" />
        </svg>
      </span>
      Insights
    </span>
  )
}

/** Page width: grows on large monitors instead of leaving wide empty margins. */
const CONTAINER = 'mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8 2xl:max-w-[100rem] 3xl:max-w-[140rem] 3xl:px-12'

export function AppShell(
  handle: Handle<{ user: User; section: Section; title: string; children?: RemixNode; actions?: RemixNode }>,
) {
  return () => {
    let { user, section, title, children, actions } = handle.props
    return (
      <Document title={title}>
        <div class="flex min-h-dvh flex-col">
          {/* Full-bleed bar; its contents line up with the page container. */}
          <header class="sticky top-0 z-20 border-b border-white/5 bg-ink-950/70 backdrop-blur-xl">
            <div class={`${CONTAINER} flex items-center gap-6 py-3`}>
              <a href={routes.dashboard.index.href()} aria-label="Insights home">
                <Logo />
              </a>
              <nav class="hidden items-center gap-1 lg:flex" aria-label="Main">
                {NAV.map((item) => (
                  <a
                    key={item.section}
                    href={item.href}
                    class="chip"
                    aria-current={item.section === section ? 'page' : undefined}
                  >
                    {item.label}
                  </a>
                ))}
              </nav>
              <div class="ml-auto flex items-center gap-3">
                {user.imageUrl ? (
                  <img src={user.imageUrl} alt="" class="size-8 rounded-full object-cover ring-2 ring-white/10" />
                ) : (
                  <span class="grid size-8 place-items-center rounded-full bg-ink-800 text-sm font-semibold">
                    {user.displayName.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span class="hidden text-sm text-ink-200 xl:block">{user.displayName}</span>
                <form method="post" action={routes.auth.logout.href()}>
                  <button type="submit" class="text-sm text-ink-400 hover:text-ink-50">
                    Log out
                  </button>
                </form>
              </div>
            </div>
          </header>

          <div class={`${CONTAINER} flex w-full flex-1 flex-col`}>
            <nav class="-mx-1 flex gap-1 overflow-x-auto py-3 lg:hidden" aria-label="Main">
              {NAV.map((item) => (
                <a
                  key={item.section}
                  href={item.href}
                  class="chip shrink-0"
                  aria-current={item.section === section ? 'page' : undefined}
                >
                  {item.label}
                </a>
              ))}
            </nav>

            <main class="flex-1 py-8">
              <div class="mb-8 flex flex-wrap items-end justify-between gap-4">
                <h1 class="font-display text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
                {actions}
              </div>
              {children}
            </main>

            <footer class="border-t border-white/5 pt-6 pb-28 text-xs text-ink-500">
              Your listening data lives in this app's own SQLite database, not with a third party. Built with Bun and Remix 3.
            </footer>
          </div>
        </div>
        <NowPlayingNow user={user} />
      </Document>
    )
  }
}

/** The floating now-playing badge. The first render never waits on Spotify; the island polls from there. */
function NowPlayingNow(handle: Handle<{ user: User }>) {
  return () => {
    let nowPlaying = peekNowPlaying(handle.props.user.id)
    return (
      <NowPlayingBadge
        statusUrl={routes.nowPlaying.status.href()}
        loginHref={routes.auth.login.href()}
        initial={{ nowPlaying, pollMs: nextPollMs(nowPlaying) }}
      />
    )
  }
}

export function Notice(handle: Handle<{ tone?: 'info' | 'warn' | 'error' | 'success'; children?: RemixNode }>) {
  return () => {
    let tone = handle.props.tone ?? 'info'
    let styles = {
      info: 'border-sky-400/20 bg-sky-400/5 text-sky-100',
      warn: 'border-amber-400/25 bg-amber-400/5 text-amber-100',
      error: 'border-rose-400/30 bg-rose-500/10 text-rose-100',
      success: 'border-brand-400/25 bg-brand-500/10 text-brand-300',
    }[tone]
    return (
      <div role={tone === 'error' ? 'alert' : 'status'} class={`rounded-xl border px-4 py-3 text-sm ${styles}`}>
        {handle.props.children}
      </div>
    )
  }
}

export function EmptyState(handle: Handle<{ title: string; children?: RemixNode }>) {
  return () => (
    <div class="card grid place-items-center gap-2 px-6 py-14 text-center">
      <p class="font-semibold">{handle.props.title}</p>
      <div class="max-w-md text-sm text-ink-400">{handle.props.children}</div>
    </div>
  )
}
