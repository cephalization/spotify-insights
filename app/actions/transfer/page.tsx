import type { Handle } from 'remix/component'

import type { Connection } from '../../lib/transfer/connections.ts'
import type { TransferJob } from '../../lib/transfer/jobs.ts'
import { destinationName } from '../../lib/transfer/destinations.ts'
import { encodeSource } from '../../lib/transfer/sources.ts'
import { SPOTIFY_DESTINATION_ID } from '../../lib/transfer/spotify.ts'
import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { formatRelative } from '../../ui/format.ts'
import { AppShell, Notice } from '../../ui/layout.tsx'

interface PlaylistOption {
  id: string
  name: string
  imageUrl: string | null
  total: number
  readable: boolean
  owner: string
}

interface DestinationOption {
  id: string
  name: string
  configured: boolean
  notes: string
}

interface TransferPageProps {
  user: User
  playlists: PlaylistOption[]
  extraSource: { value: string; label: string } | null
  connections: Connection[]
  destinations: DestinationOption[]
  formats: { id: string; label: string }[]
  jobs: TransferJob[]
  error?: string
  reconnect?: boolean
}

function SourceOption(
  handle: Handle<{ value: string; label: string; detail: string; imageUrl?: string | null; icon?: string; checked?: boolean; disabled?: boolean }>,
) {
  return () => {
    let { value, label, detail, imageUrl, icon = '♥', checked, disabled } = handle.props
    return (
      <label
        class={`flex items-center gap-3 rounded-xl border border-transparent px-3 py-2 transition has-checked:border-brand-400/50 has-checked:bg-brand-500/10 ${
          disabled ? 'opacity-45' : 'cursor-pointer hover:bg-white/5'
        }`}
      >
        <input type="radio" name="source" value={value} defaultChecked={checked} disabled={disabled} required class="accent-brand-500" />
        {imageUrl ? (
          <img src={imageUrl} alt="" loading="lazy" class="size-10 rounded-md object-cover" />
        ) : (
          <span class="grid size-10 place-items-center rounded-md bg-gradient-to-br from-accent-500/60 to-brand-600/60 text-sm">{icon}</span>
        )}
        <span class="min-w-0 flex-1">
          <span class="block truncate text-sm font-medium">{label}</span>
          <span class="block truncate text-xs text-ink-400">{detail}</span>
        </span>
      </label>
    )
  }
}

export function TransferPage(handle: Handle<TransferPageProps>) {
  return () => {
    let { user, playlists, extraSource, connections, destinations, formats, jobs, error, reconnect } = handle.props
    let readable = playlists.filter((playlist) => playlist.readable)
    let unreadable = playlists.filter((playlist) => !playlist.readable)
    let connected = new Map(connections.map((connection) => [connection.service, connection]))

    return (
      <AppShell user={user} section="transfer" title="Playlists">
        <p class="-mt-5 mb-6 max-w-2xl text-sm text-ink-400">
          Turn your Liked Songs, a playlist, or your top tracks into a new private playlist on Spotify. You can also download
          them as a file or transfer them to another service.
        </p>
        {error ? (
          <div class="mb-6">
            <Notice tone="error">
              {error}
              {reconnect ? (
                <>
                  {' '}
                  <a data-rmx-document href={routes.auth.login.href()} class="font-semibold underline">
                    Reconnect Spotify
                  </a>
                </>
              ) : null}
            </Notice>
          </div>
        ) : null}

        {/* data-rmx-document: downloads and job redirects are full document navigations. */}
        <form method="get" action={routes.transfer.download.href()} data-rmx-document class="grid gap-4 lg:grid-cols-[1fr_22rem] 2xl:grid-cols-[1fr_26rem]">
          <section class="card min-w-0 p-4 sm:p-5">
            <h2 class="px-1 pb-3 font-semibold">1. Choose your tracks</h2>
            <div class="max-h-[34rem] space-y-1 overflow-y-auto pr-1 2xl:grid 2xl:max-h-[44rem] 2xl:grid-cols-2 2xl:content-start 2xl:gap-1 2xl:space-y-0">
              {extraSource ? (
                <SourceOption value={extraSource.value} label={extraSource.label} detail="From your Insights dashboard" icon="▤" checked />
              ) : null}
              <SourceOption value={encodeSource({ kind: 'liked' })} label="Liked Songs" detail="Your saved tracks" checked={!extraSource} />
              {[
                ['4w', 'last 4 weeks'],
                ['1y', 'last 12 months'],
                ['all', 'all time'],
              ].map(([range, label]) => (
                <SourceOption
                  key={range}
                  value={encodeSource({ kind: 'top', range: range!, limit: 50 })}
                  label={`Top 50 tracks · ${label}`}
                  icon="▤"
                  detail="From your listening history (pick any range on Insights → More)"
                />
              ))}
              {readable.map((playlist) => (
                <SourceOption
                  key={playlist.id}
                  value={encodeSource({ kind: 'playlist', id: playlist.id, name: playlist.name })}
                  label={playlist.name}
                  detail={`${playlist.total} tracks`}
                  imageUrl={playlist.imageUrl}
                />
              ))}
            </div>
            {unreadable.length > 0 ? (
              <details class="mt-3 px-1 text-sm">
                <summary class="cursor-pointer text-ink-400">
                  {unreadable.length} followed playlists can't be read
                </summary>
                <p class="mt-2 text-xs text-ink-500">
                  Since February 2026, Spotify only lets Development Mode apps read the tracks of playlists you own or collaborate
                  on. To move one of these, open it in Spotify, use "Add to other playlist" to copy its songs into a playlist you own,
                  and transfer that.
                </p>
                <ul class="mt-2 space-y-1 text-xs text-ink-400">
                  {unreadable.map((playlist) => (
                    <li key={playlist.id} class="truncate">
                      {playlist.name} <span class="text-ink-500">by {playlist.owner}</span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>

          <div class="min-w-0 space-y-4">
            <section class="card p-5">
              <h2 class="font-semibold">2. Create it on Spotify</h2>
              <p class="mt-1 text-xs text-ink-400">Makes a new private playlist in your Spotify account.</p>
              <button
                type="submit"
                formMethod="post"
                formAction={routes.transfer.start.href()}
                name="destination"
                value={SPOTIFY_DESTINATION_ID}
                class="btn-primary mt-4"
              >
                Create playlist on Spotify
              </button>
            </section>

            <section class="card p-5">
              <h2 class="font-semibold">Or download a file</h2>
              <p class="mt-1 text-xs text-ink-400">Works with most transfer tools. CSV includes ISRCs.</p>
              <div class="mt-4 flex flex-wrap gap-2">
                {formats.map((format) => (
                  <button key={format.id} type="submit" name="format" value={format.id} class="btn-ghost">
                    {format.label}
                  </button>
                ))}
              </div>
            </section>

            <section class="card p-5">
              <h2 class="font-semibold">Or transfer to another service</h2>
              <ul class="mt-4 space-y-3">
                {destinations.map((destination) => {
                  let connection = connected.get(destination.id)
                  return (
                    <li key={destination.id} class="rounded-xl bg-white/[0.03] p-3">
                      <div class="flex items-center justify-between gap-2">
                        <span class="font-medium">{destination.name}</span>
                        {connection ? (
                          <span class="text-xs text-brand-300">● {connection.accountName ?? 'Connected'}</span>
                        ) : null}
                      </div>
                      {!destination.configured ? (
                        <p class="mt-1 text-xs text-ink-500">Not set up yet.</p>
                      ) : connection ? (
                        <>
                          <p class="mt-1 text-xs text-ink-400">{destination.notes}</p>
                          <div class="mt-3 flex items-center gap-3">
                            <button
                              type="submit"
                              formMethod="post"
                              formAction={routes.transfer.start.href()}
                              name="destination"
                              value={destination.id}
                              class="btn-primary"
                            >
                              Transfer to {destination.name}
                            </button>
                            <button
                              type="submit"
                              formMethod="post"
                              formAction={routes.transfer.disconnect.href({ service: destination.id })}
                              formNoValidate
                              class="text-xs text-ink-500 hover:text-ink-50"
                            >
                              Disconnect
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <p class="mt-1 text-xs text-ink-400">{destination.notes}</p>
                          <a data-rmx-document href={routes.transfer.connect.href({ service: destination.id })} class="btn-ghost mt-3">
                            Connect {destination.name}
                          </a>
                        </>
                      )}
                    </li>
                  )
                })}
              </ul>
            </section>
          </div>
        </form>

        {jobs.length > 0 ? (
          <section class="card mt-4 p-5">
            <h2 class="mb-3 font-semibold">Recent playlists and transfers</h2>
            <ul class="divide-y divide-white/5 text-sm">
              {jobs.map((job) => (
                <li key={job.id} class="flex items-center gap-3 py-2">
                  <a href={routes.transfer.job.href({ jobId: String(job.id) })} class="min-w-0 flex-1 truncate hover:text-brand-300">
                    {job.sourceName} → {destinationName(job.destination)}
                  </a>
                  <span class="text-xs text-ink-400 tabular-nums">
                    {job.matched}/{job.total} matched
                  </span>
                  <span class={`text-xs ${job.status === 'failed' ? 'text-rose-300' : job.status === 'done' ? 'text-brand-300' : 'text-amber-200'}`}>
                    {job.status}
                  </span>
                  <span class="w-24 text-right text-xs text-ink-500">{formatRelative(job.createdAt)}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </AppShell>
    )
  }
}
