import type { Handle, RemixNode } from 'remix/component'

import { spotifyRedirectUri } from '../env.ts'
import { routes } from '../routes.ts'
import { Logo, Notice } from '../ui/layout.tsx'
import { CopyButton } from '../ui/public/copy-button.tsx'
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
    title: 'Make it a playlist',
    body: 'Turn your top tracks, any year, or forgotten favorites into a Spotify playlist in one click, or download them as CSV, JSON or XSPF.',
  },
]

export interface SetupStatus {
  spotify: boolean
  appleMusic: boolean
  tidal: boolean
  youtube: boolean
}

function Check(handle: Handle<{ done: boolean; optional?: boolean; title: string; children?: RemixNode }>) {
  return () => (
    <li class="flex gap-4">
      <span
        class={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold ${
          handle.props.done ? 'bg-brand-500 text-ink-950' : handle.props.optional ? 'border border-white/15 text-ink-500' : 'border-2 border-amber-300/70 text-amber-200'
        }`}
      >
        {handle.props.done ? '✓' : handle.props.optional ? '·' : '!'}
      </span>
      <div class="min-w-0 flex-1">
        <p class="font-semibold text-ink-50">
          {handle.props.title}
          {handle.props.optional ? <span class="ml-2 text-xs font-normal text-ink-500">optional</span> : null}
        </p>
        <div class="mt-1 space-y-2 text-sm text-ink-400">{handle.props.children}</div>
      </div>
    </li>
  )
}

const code = 'rounded bg-ink-800 px-1.5 py-0.5 font-mono text-[0.8em] text-ink-200'

function SetupChecklist(handle: Handle<{ setup: SetupStatus }>) {
  return () => {
    let { setup } = handle.props
    let body = (
      <ol class="mt-5 space-y-6">
        <Check done={setup.spotify} title="Create a Spotify app">
          <p>
            Go to{' '}
            <a class="text-brand-300 underline" href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer">
              developer.spotify.com/dashboard
            </a>
            , create an app, and select <strong class="text-ink-200">Web API</strong>. Development Mode needs Spotify Premium on the
            owner's account and allows up to 5 users.
          </p>
          <p class="flex flex-wrap items-center gap-2">
            Redirect URI: <code class={code}>{spotifyRedirectUri}</code> <CopyButton text={spotifyRedirectUri} />
          </p>
          <p class="text-xs text-ink-500">Spotify only accepts loopback IPs like 127.0.0.1 here, not "localhost".</p>
          {setup.spotify ? null : (
            <p>
              Then run <code class={code}>bun run setup</code> and restart the server.
            </p>
          )}
        </Check>
        <Check done={false} optional title="Request your full history">
          <p>
            On{' '}
            <a class="text-brand-300 underline" href="https://www.spotify.com/account/privacy/" target="_blank" rel="noreferrer">
              spotify.com/account/privacy
            </a>
            , tick <strong class="text-ink-200">Extended streaming history</strong> and confirm the email. Spotify says it can take
            up to 30 days. Until then, sync collects plays from today onward.
          </p>
        </Check>
        <Check done={setup.appleMusic} optional title="Apple Music transfers">
          <p>
            Set <code class={code}>APPLE_MUSIC_TEAM_ID</code>, <code class={code}>APPLE_MUSIC_KEY_ID</code> and{' '}
            <code class={code}>APPLE_MUSIC_PRIVATE_KEY_PATH</code>, or run <code class={code}>bun run setup</code>.
          </p>
        </Check>
        <Check done={setup.tidal || setup.youtube} optional title="TIDAL / YouTube Music transfers">
          <p>
            {setup.tidal ? 'TIDAL ✓' : 'TIDAL: TIDAL_CLIENT_ID / _SECRET'} ·{' '}
            {setup.youtube ? 'YouTube ✓' : 'YouTube: GOOGLE_CLIENT_ID / _SECRET'}
          </p>
        </Check>
      </ol>
    )

    return setup.spotify ? (
      <details class="card p-6 text-sm">
        <summary class="cursor-pointer font-semibold">Setup checklist</summary>
        {body}
      </details>
    ) : (
      <section id="setup" class="card border-amber-300/20 p-6 animate-rise">
        <p class="eyebrow text-amber-200">First run</p>
        <h2 class="mt-1 text-xl font-bold">Connect your own Spotify app</h2>
        <p class="mt-1 text-sm text-ink-400">Spotify only lets each developer app access its own users, so this app runs on credentials you create. It takes about two minutes.</p>
        {body}
      </section>
    )
  }
}

export function LandingPage(handle: Handle<{ returnTo: string | null; error: string | null; setup: SetupStatus }>) {
  return () => {
    let { returnTo, error, setup } = handle.props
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
                {/* OAuth leaves the site, so opt out of Remix's in-page navigation (it can't follow cross-origin redirects). */}
                <a
                  data-rmx-document
                  href={setup.spotify ? loginHref : '#setup'}
                  class={`btn-primary px-6 py-3 text-base ${setup.spotify ? '' : 'pointer-events-none opacity-40'}`}
                  aria-disabled={setup.spotify ? undefined : 'true'}
                >
                  <svg viewBox="0 0 24 24" class="size-5" fill="currentColor" aria-hidden="true">
                    <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.6 14.4a.62.62 0 0 1-.86.2c-2.35-1.43-5.3-1.76-8.79-.96a.62.62 0 1 1-.28-1.21c3.81-.87 7.08-.5 9.72 1.11.3.18.39.57.2.86Zm1.22-2.72a.78.78 0 0 1-1.07.26c-2.69-1.65-6.79-2.13-9.97-1.17a.78.78 0 1 1-.45-1.49c3.63-1.1 8.15-.57 11.23 1.33.37.22.48.7.26 1.07Zm.1-2.83C14.7 8.94 9.37 8.76 6.3 9.7a.94.94 0 1 1-.55-1.8c3.53-1.07 9.4-.86 13.1 1.33a.94.94 0 0 1-.96 1.62Z" />
                  </svg>
                  Connect Spotify
                </a>
                <span class="text-sm text-ink-500">Only changes your account when you ask it to create a playlist.</span>
              </div>
            </section>

            {setup.spotify ? null : <SetupChecklist setup={setup} />}

            <section class="grid gap-4 sm:grid-cols-3">
              {FEATURES.map((feature, index) => (
                <article key={feature.title} class="card p-6 animate-rise" style={{ animationDelay: `${100 + index * 80}ms` }}>
                  <h2 class="font-semibold">{feature.title}</h2>
                  <p class="mt-2 text-sm text-ink-400">{feature.body}</p>
                </article>
              ))}
            </section>

            {setup.spotify ? <SetupChecklist setup={setup} /> : null}
          </main>
        </div>
      </Document>
    )
  }
}
