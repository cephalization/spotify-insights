import type { Handle } from 'remix/component'

import { spotifyRedirectUri } from '../lib/spotify/provider.ts'
import { routes } from '../routes.ts'
import { Logo, Notice } from '../ui/layout.tsx'
import { Document } from './document.tsx'

const FEATURES = [
  {
    title: 'Any time range',
    body: 'Top songs, artists, albums and playlists for any dates you choose, not just the API’s fixed 4-week, 6-month and 1-year windows.',
  },
  {
    title: 'Your whole history',
    body: 'Import Spotify’s Extended Streaming History export (every stream since you signed up), then keep it current with automatic syncing.',
  },
  {
    title: 'Take it with you',
    body: 'Export playlists, liked songs, or your top tracks as CSV, JSON or XSPF, or copy them to TIDAL or YouTube Music, matched by ISRC.',
  },
]

export function LandingPage(handle: Handle<{ returnTo: string | null; error: string | null }>) {
  return () => {
    let { returnTo, error } = handle.props
    let loginHref = routes.auth.login.href() + (returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : '')

    return (
      <Document title="Welcome">
        <div class="mx-auto flex min-h-dvh max-w-5xl flex-col px-6">
          <header class="py-6">
            <Logo />
          </header>
          <main class="grid flex-1 content-center gap-14 py-12">
            <section class="max-w-3xl animate-rise">
              <p class="eyebrow text-brand-400">Spotify listening insights</p>
              <h1 class="mt-4 font-display text-5xl font-extrabold tracking-tight text-balance sm:text-6xl">
                See what you <span class="bg-gradient-to-r from-brand-300 to-accent-400 bg-clip-text text-transparent">actually</span> listen to.
              </h1>
              <p class="mt-5 max-w-2xl text-lg text-pretty text-ink-400">
                A private dashboard for your Spotify history that runs on your own machine. Pick any time range, see your
                most-played music, and move it to another service.
              </p>
              {error ? (
                <div class="mt-6 max-w-xl">
                  <Notice tone="error">{error}</Notice>
                </div>
              ) : null}
              <div class="mt-8 flex flex-wrap items-center gap-4">
                <a href={loginHref} class="btn-primary px-6 py-3 text-base">
                  <svg viewBox="0 0 24 24" class="size-5" fill="currentColor" aria-hidden="true">
                    <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.6 14.4a.62.62 0 0 1-.86.2c-2.35-1.43-5.3-1.76-8.79-.96a.62.62 0 1 1-.28-1.21c3.81-.87 7.08-.5 9.72 1.11.3.18.39.57.2.86Zm1.22-2.72a.78.78 0 0 1-1.07.26c-2.69-1.65-6.79-2.13-9.97-1.17a.78.78 0 1 1-.45-1.49c3.63-1.1 8.15-.57 11.23 1.33.37.22.48.7.26 1.07Zm.1-2.83C14.7 8.94 9.37 8.76 6.3 9.7a.94.94 0 1 1-.55-1.8c3.53-1.07 9.4-.86 13.1 1.33a.94.94 0 0 1-.96 1.62Z" />
                  </svg>
                  Connect Spotify
                </a>
                <span class="text-sm text-ink-500">Read-only access. Nothing is posted to your account.</span>
              </div>
            </section>

            <section class="grid gap-4 sm:grid-cols-3">
              {FEATURES.map((feature, index) => (
                <article key={feature.title} class="card p-6 animate-rise" style={{ animationDelay: `${100 + index * 80}ms` }}>
                  <h2 class="font-semibold">{feature.title}</h2>
                  <p class="mt-2 text-sm text-ink-400">{feature.body}</p>
                </article>
              ))}
            </section>

            <details class="card p-6 text-sm text-ink-400">
              <summary class="cursor-pointer font-semibold text-ink-50">Setting up your own Spotify app</summary>
              <ol class="mt-4 list-decimal space-y-2 pl-5">
                <li>
                  Create an app at{' '}
                  <a class="text-brand-300 underline" href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer">
                    developer.spotify.com/dashboard
                  </a>{' '}
                  and choose the Web API. Development Mode apps need the owner to have Spotify Premium and allow up to 5 users.
                </li>
                <li>
                  Add this redirect URI: <code class="rounded bg-ink-800 px-1.5 py-0.5 text-ink-200">{spotifyRedirectUri}</code>.
                  Spotify only accepts loopback IPs like 127.0.0.1 here, not <code>localhost</code>.
                </li>
                <li>
                  Run <code class="rounded bg-ink-800 px-1.5 py-0.5 text-ink-200">bun run setup</code> to save the client ID and
                  secret to <code>.env</code>.
                </li>
              </ol>
            </details>
          </main>
        </div>
      </Document>
    )
  }
}
