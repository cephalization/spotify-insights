import type { Handle } from 'remix/component'

// "Add to queue" for any track row, server- or browser-rendered. It's a plain button carrying data
// attributes; the now-playing island (mounted on every page) handles clicks on it with one delegated
// listener, so a page with a hundred rows doesn't hydrate a hundred islands.

export const QUEUE_URI_ATTRIBUTE = 'data-queue-uri'

const TRACK_URI = /^spotify:track:[A-Za-z0-9]+$/

/** Shown on row hover (always on touch screens). Renders nothing for plays without a track URI. */
export function QueueButton(handle: Handle<{ uri: string | null | undefined; name: string; class?: string }>) {
  return () => {
    let { uri, name } = handle.props
    if (!uri || !TRACK_URI.test(uri)) return null
    return (
      <button
        type="button"
        data-queue-uri={uri}
        data-queue-name={name}
        title="Add to queue"
        aria-label={`Add ${name} to your Spotify queue`}
        class={`grid size-7 shrink-0 place-items-center rounded-full text-ink-400 opacity-0 transition group-hover:opacity-100 hover:bg-white/10 hover:text-ink-50 focus-visible:opacity-100 data-[state=done]:text-brand-400 data-[state=done]:opacity-100 data-[state=pending]:opacity-100 [@media(hover:none)]:opacity-100 ${handle.props.class ?? ''}`}
      >
        <svg viewBox="0 0 24 24" class="size-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <path d="M3 6h12M3 12h12M3 18h7M18 13v8M14 17h8" />
        </svg>
      </button>
    )
  }
}
