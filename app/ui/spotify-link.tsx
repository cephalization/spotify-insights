import type { Handle, RemixNode } from 'remix/component'

import { spotifyHref } from './format.ts'

/** A title that opens on Spotify: the exact item when its URI is known, otherwise a search for it. */
export function SpotifyLink(handle: Handle<{ uri?: string | null; query: string; class?: string; children?: RemixNode }>) {
  return () => {
    let { uri, query, children } = handle.props
    return (
      <a
        href={spotifyHref(uri, query)}
        target="_blank"
        rel="noreferrer"
        class={handle.props.class ?? 'hover:text-brand-300 hover:underline'}
      >
        {children}
      </a>
    )
  }
}
