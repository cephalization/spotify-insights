import type { Handle } from 'remix/component'

import { WEB_SIZES, type ArtistWeb, type WebLayer } from '../../lib/artist-web.ts'
import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { AppShell, EmptyState } from '../../ui/layout.tsx'
import { ArtistWebView, describeEdge, edgeWeight, LAYERS } from './public/artist-web.tsx'

const STRONGEST = 25

export function ArtistWebPage(handle: Handle<{ user: User; web: ArtistWeb; size: number; artist: string | null }>) {
  return () => {
    let { user, web, size, artist } = handle.props
    if (web.nodes.length < 5 || web.edges.length === 0) {
      return (
        <AppShell user={user} section="web" title="Artist web">
          <EmptyState title="Not enough listening yet">
            The web connects artists you play back to back and keep together. It fills in once you have some history: import your data or let a few syncs run.
          </EmptyState>
        </AppShell>
      )
    }

    let all = new Set<WebLayer>(LAYERS.map((layer) => layer.key))
    let strongest = [...web.edges].sort((p, q) => edgeWeight(q, all) - edgeWeight(p, all)).slice(0, STRONGEST)

    return (
      <AppShell user={user} section="web" title="Artist web">
        <p class="-mt-5 mb-6 max-w-3xl text-sm text-ink-400">
          Your {web.nodes.length} most-played artists, connected by how you actually listen: who you play back to back, who shares your
          playlists, and who you find in the same mixes. Click an artist to see who they're tied to and why.
        </p>

        <ArtistWebView web={web} size={size} sizes={WEB_SIZES} initialArtist={artist} />

        <section class="card mt-8 p-6">
          <h2 class="text-lg font-semibold">Strongest connections</h2>
          <p class="mt-1 mb-4 text-xs text-ink-400">Across all three layers, relative to how much you play each artist</p>
          <ol class="divide-y divide-white/5">
            {strongest.map((edge) => {
              let a = web.nodes[edge.a]!
              let b = web.nodes[edge.b]!
              return (
                <li key={`${edge.a}:${edge.b}`} class="py-2.5">
                  <p class="text-sm font-medium">
                    <a href={routes.explore.artist.href({ name: a.name })} class="hover:text-brand-300 hover:underline">
                      {a.name}
                    </a>
                    <span class="text-ink-500"> & </span>
                    <a href={routes.explore.artist.href({ name: b.name })} class="hover:text-brand-300 hover:underline">
                      {b.name}
                    </a>
                  </p>
                  {describeEdge(edge, web.nodes, edge.a, all).map((line) => (
                    <p class="text-xs text-ink-400">{line}</p>
                  ))}
                </li>
              )
            })}
          </ol>
        </section>
      </AppShell>
    )
  }
}
