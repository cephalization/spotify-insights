import type { Handle } from 'remix/component'

import { WEB_SIZES, type ArtistWeb, type WebEdge, type WebLayer, type WebNode } from '../../lib/artist-web.ts'
import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { AppShell, EmptyState } from '../../ui/layout.tsx'
import { ArtistWebView, edgeWeight, formatDay, LAYERS, pluralize } from './public/artist-web.tsx'

const STRONGEST = 30
/** Cards shown before "Show more". */
const SHOWN = 9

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

    let all = new Set<WebLayer>(LAYERS.filter((layer) => layer.on).map((layer) => layer.key))
    let strongest = [...web.edges].sort((p, q) => edgeWeight(q, all) - edgeWeight(p, all)).slice(0, STRONGEST)
    let top = strongest[0] ? edgeWeight(strongest[0], all) : 1

    return (
      <AppShell user={user} section="web" title="Artist web">
        <p class="-mt-5 mb-6 max-w-3xl text-sm text-ink-400">
          Your {web.nodes.length} most-played artists, connected by how you actually listen: who you play back to back, who shares your
          playlists, who records together, and who you find in the same mixes. Shaded areas are scenes, groups that belong together.
          Click an artist to see who they're tied to and why, or press play to watch the web grow since {web.years.first}.
        </p>

        <ArtistWebView web={web} size={size} sizes={WEB_SIZES} initialArtist={artist} />

        <section class="mt-12">
          <h2 class="font-display text-2xl font-semibold tracking-tight">Strongest connections</h2>
          <p class="mt-1 mb-6 max-w-2xl text-sm text-ink-400">
            The pairs that belong together most in your listening, by everything except discovery dates, and relative to how much you play each artist.
          </p>
          <ol class="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
            {strongest.slice(0, SHOWN).map((edge, i) => (
              <ConnectionCard key={`${edge.a}:${edge.b}`} edge={edge} rank={i + 1} web={web} top={top} />
            ))}
          </ol>
          {strongest.length > SHOWN ? (
            <details class="group mt-4">
              <summary class="btn-ghost cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                <span class="group-open:hidden">Show {strongest.length - SHOWN} more</span>
                <span class="hidden group-open:inline">Show fewer</span>
              </summary>
              <ol class="mt-4 grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
                {strongest.slice(SHOWN).map((edge, i) => (
                  <ConnectionCard key={`${edge.a}:${edge.b}`} edge={edge} rank={SHOWN + i + 1} web={web} top={top} />
                ))}
              </ol>
            </details>
          ) : null}
        </section>
      </AppShell>
    )
  }
}

function Avatar(handle: Handle<{ node: WebNode; class?: string }>) {
  return () => {
    let { node } = handle.props
    let base = `size-12 shrink-0 rounded-full ring-4 ring-ink-900 ${handle.props.class ?? ''}`
    return node.imageUrl ? (
      <img src={node.imageUrl} alt="" loading="lazy" class={`${base} object-cover`} />
    ) : (
      <span class={`${base} grid place-items-center bg-ink-800 font-semibold text-ink-400`}>{node.name.slice(0, 1).toUpperCase()}</span>
    )
  }
}

const ICONS: Record<WebLayer, string> = {
  // Two arrows, one each way.
  sessions: 'M7 7h11l-3-3M17 17H6l3 3',
  // A list.
  playlists: 'M4 6h10M4 12h10M4 18h6M17 14v6m0 0a2 2 0 1 1-2-2 2 2 0 0 1 2 2Zm0-6 3-1',
  // Two people.
  features: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-6 9a6 6 0 0 1 12 0M16 11a3 3 0 1 0 0-6M17 14a6 6 0 0 1 4 6',
  // A star burst.
  discovered: 'M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8',
  // A radio wave.
  sources: 'M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2Zm-4.2 3.2a6 6 0 0 1 0-8.4m8.4 0a6 6 0 0 1 0 8.4M5 19a10 10 0 0 1 0-14m14 0a10 10 0 0 1 0 14',
}

function Reason(handle: Handle<{ layer: WebLayer; title: string; detail?: string; names?: string[]; more?: number }>) {
  return () => {
    let { layer, title, detail, names, more } = handle.props
    return (
      <li class="flex gap-3">
        <span class="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-brand-500/10 text-brand-300">
          <svg viewBox="0 0 24 24" class="size-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d={ICONS[layer]} />
          </svg>
        </span>
        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium text-ink-50">{title}</p>
          {detail ? <p class="mt-0.5 text-xs text-ink-400">{detail}</p> : null}
          {names?.length ? (
            <ul class="mt-1.5 flex flex-wrap gap-1.5">
              {names.map((name) => (
                <li class="max-w-full truncate rounded-full bg-white/5 px-2.5 py-0.5 text-xs text-ink-200">{name}</li>
              ))}
              {more ? <li class="px-1 py-0.5 text-xs text-ink-400">+{more} more</li> : null}
            </ul>
          ) : null}
        </div>
      </li>
    )
  }
}

function ConnectionCard(handle: Handle<{ edge: WebEdge; rank: number; web: ArtistWeb; top: number }>) {
  return () => {
    let { edge, rank, web, top } = handle.props
    let a = web.nodes[edge.a]!
    let b = web.nodes[edge.b]!
    let all = new Set<WebLayer>(LAYERS.filter((layer) => layer.on).map((layer) => layer.key))
    let strength = Math.max(6, Math.round(Math.sqrt(edgeWeight(edge, all) / top) * 100))
    let { sessions, playlists, sources, features, discovered } = edge
    return (
      <li class="card flex flex-col gap-4 p-5">
        <div class="flex items-center gap-4">
          <div class="flex shrink-0 -space-x-3">
            <Avatar node={a} />
            <Avatar node={b} />
          </div>
          <div class="min-w-0 flex-1">
            <p class="text-xs font-semibold text-ink-500 tabular-nums">#{rank}</p>
            <p class="font-display text-base leading-snug font-semibold">
              <a href={routes.explore.artist.href({ name: a.name })} class="hover:text-brand-300 hover:underline">
                {a.name}
              </a>
              <span class="font-normal text-ink-500"> & </span>
              <a href={routes.explore.artist.href({ name: b.name })} class="hover:text-brand-300 hover:underline">
                {b.name}
              </a>
            </p>
          </div>
          <a
            href={`?artist=${encodeURIComponent(a.name)}`}
            class="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold text-ink-400 hover:bg-white/5 hover:text-ink-50"
            title={`Show ${a.name} on the map`}
          >
            Map
          </a>
        </div>
        <div class="h-1.5 overflow-hidden rounded-full bg-white/5" role="img" aria-label={`Connection strength ${strength} out of 100`}>
          <div class="h-full rounded-full bg-brand-500" style={{ width: `${strength}%` }} />
        </div>
        <ul class="flex flex-col gap-3">
          {sessions ? (
            <Reason
              layer="sessions"
              title={`Played back to back ${pluralize(sessions.ab + sessions.ba, 'time')}`}
              detail={[sessions.ab ? `${a.name} first ${pluralize(sessions.ab, 'time')}` : '', sessions.ba ? `${b.name} first ${pluralize(sessions.ba, 'time')}` : '']
                .filter(Boolean)
                .join(' · ')}
            />
          ) : null}
          {playlists ? (
            <Reason
              layer="playlists"
              title={playlists.count === 1 ? 'On one of your playlists' : `On ${playlists.count} of your playlists`}
              names={playlists.names}
              more={playlists.count - playlists.names.length}
            />
          ) : null}
          {features ? (
            <Reason
              layer="features"
              title={features.count === 1 ? 'On a song together' : `On ${features.count} songs together`}
              names={features.names}
              more={features.count - features.names.length}
            />
          ) : null}
          {sources ? (
            <Reason
              layer="sources"
              title={sources.count === 1 ? 'Both played from the same mix' : `Both played from ${sources.count} mixes and playlists`}
              names={sources.names}
              more={sources.count - sources.names.length}
            />
          ) : null}
          {discovered ? (
            <Reason
              layer="discovered"
              title={`First heard on the same day, ${formatDay(discovered.day)}`}
              detail={discovered.others ? `along with ${pluralize(discovered.others, 'other artist')} of yours` : undefined}
            />
          ) : null}
        </ul>
      </li>
    )
  }
}
