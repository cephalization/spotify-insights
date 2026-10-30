import { clientEntry, navigate, on, type Handle } from 'remix/component'

// Apple Music has no OAuth redirect: MusicKit JS opens Apple's sign-in, returns a Music User Token,
// and we post that token to the server, which validates it and stores it encrypted.

const MUSICKIT_SRC = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js'

interface MusicKitInstance {
  authorize(): Promise<string>
}

interface MusicKitGlobal {
  configure(options: { developerToken: string; app: { name: string; build: string } }): Promise<MusicKitInstance> | MusicKitInstance
}

declare global {
  interface Window {
    MusicKit?: MusicKitGlobal
  }
}

function loadMusicKit(signal: AbortSignal): Promise<MusicKitGlobal> {
  if (window.MusicKit) return Promise.resolve(window.MusicKit)
  return new Promise((resolve, reject) => {
    document.addEventListener('musickitloaded', () => resolve(window.MusicKit!), { once: true, signal })
    if (!document.querySelector(`script[src="${MUSICKIT_SRC}"]`)) {
      let script = document.createElement('script')
      script.src = MUSICKIT_SRC
      script.async = true
      script.onerror = () => reject(new Error('Could not load MusicKit JS from Apple'))
      document.head.append(script)
    }
  })
}

type State = 'idle' | 'loading' | 'authorizing' | 'saving' | 'error'

const LABELS: Record<State, string> = {
  idle: 'Sign in with Apple Music',
  loading: 'Loading MusicKit…',
  authorizing: 'Waiting for Apple…',
  saving: 'Saving connection…',
  error: 'Try again',
}

export const AppleMusicConnect = clientEntry(
  import.meta.url,
  function AppleMusicConnect(handle: Handle<{ developerToken: string; tokenAction: string; appName: string }>) {
    let state: State = 'idle'
    let error: string | null = null

    async function connect(signal: AbortSignal) {
      error = null
      try {
        state = 'loading'
        handle.update()
        let MusicKit = await loadMusicKit(signal)
        let music = await MusicKit.configure({
          developerToken: handle.props.developerToken,
          app: { name: handle.props.appName, build: '1.0.0' },
        })

        state = 'authorizing'
        handle.update()
        let userToken = await music.authorize()
        if (!userToken) throw new Error('Apple Music authorization was cancelled')

        state = 'saving'
        handle.update()
        let body = new FormData()
        body.set('userToken', userToken)
        let response = await fetch(handle.props.tokenAction, { method: 'POST', body, signal })
        if (!response.ok) throw new Error(await response.text())
        await navigate(response.url, { history: 'replace' })
      } catch (caught) {
        if (signal.aborted) return
        state = 'error'
        error = caught instanceof Error ? caught.message : String(caught)
        handle.update()
      }
    }

    return () => {
      let busy = state === 'loading' || state === 'authorizing' || state === 'saving'
      return (
        <div class="space-y-3">
          <button
            type="button"
            class="btn bg-white text-ink-950 hover:bg-ink-200"
            disabled={busy}
            aria-busy={busy}
            mix={on('click', (_event, signal) => connect(signal))}
          >
            {busy ? (
              <span class="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
            ) : (
              <svg viewBox="0 0 24 24" class="size-4" fill="currentColor" aria-hidden="true">
                <path d="M16.37 12.6c-.02-2.2 1.8-3.26 1.88-3.31-1.02-1.5-2.62-1.7-3.19-1.73-1.36-.14-2.65.8-3.34.8-.69 0-1.75-.78-2.88-.76-1.48.02-2.85.86-3.61 2.19-1.54 2.67-.39 6.62 1.11 8.79.73 1.06 1.6 2.25 2.75 2.2 1.1-.04 1.52-.71 2.85-.71 1.33 0 1.71.71 2.88.69 1.19-.02 1.94-1.08 2.67-2.14.84-1.23 1.19-2.42 1.21-2.48-.03-.01-2.32-.89-2.34-3.53ZM14.18 6.13c.61-.74 1.02-1.76.91-2.78-.88.04-1.94.59-2.57 1.32-.56.65-1.06 1.69-.92 2.69.98.08 1.98-.5 2.58-1.23Z" />
              </svg>
            )}
            {LABELS[state]}
          </button>
          {error ? (
            <p role="alert" class="text-sm text-rose-300">
              {error}
            </p>
          ) : null}
        </div>
      )
    }
  },
)
