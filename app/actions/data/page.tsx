import type { Handle } from 'remix/component'

import type { EnrichStatus } from '../../lib/enrich.ts'
import type { DataCoverage, ImportSummary } from '../../lib/plays.ts'
import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { StatCard } from '../../ui/charts.tsx'
import { formatDate, formatNumber, formatRelative, yearOf } from '../../ui/format.ts'
import { AppShell, Notice } from '../../ui/layout.tsx'
import { EnrichProgress } from '../../ui/public/enrich-progress.tsx'
import { PendingForm } from '../../ui/public/pending-form.tsx'

export interface Flash {
  tone: 'success' | 'error'
  message: string
}

interface DataPageProps {
  user: User
  coverage: DataCoverage
  imports: ImportSummary[]
  syncCron: string
  enrichment: EnrichStatus
  metadata: { tracks: number; withMetadata: number; artists: number; withImages: number }
  flash?: Flash
}

export function DataPage(handle: Handle<DataPageProps>) {
  return () => {
    let { user, coverage, imports, syncCron, enrichment, metadata, flash } = handle.props

    return (
      <AppShell user={user} section="data" title="Data & Sync">
        {flash ? (
          <div class="mb-6">
            <Notice tone={flash.tone}>{flash.message}</Notice>
          </div>
        ) : null}

        <div class="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard label="Total plays stored" value={formatNumber(coverage.total)} />
          <StatCard label="From your export" value={formatNumber(coverage.fromHistory)} />
          <StatCard label="From sync" value={formatNumber(coverage.fromSync)} />
          <StatCard
            label="Coverage"
            value={coverage.first ? String(yearOf(coverage.first, user.timeZone)) : '—'}
            detail={coverage.first && coverage.last ? `${formatDate(coverage.first, user.timeZone)} – ${formatDate(coverage.last, user.timeZone)}` : 'No data yet'}
          />
        </div>

        <div class="mt-4 grid gap-4 lg:grid-cols-2">
          <section class="card p-6">
            <p class="eyebrow">Step 1</p>
            <h2 class="mt-1 text-lg font-semibold">Import your full history</h2>
            <p class="mt-2 text-sm text-ink-400">
              The API only exposes your last 50 plays. For everything before that, request{' '}
              <strong class="text-ink-200">Extended streaming history</strong> on Spotify's{' '}
              <a class="text-brand-300 underline" href="https://www.spotify.com/account/privacy/" target="_blank" rel="noreferrer">
                privacy page
              </a>
              . It usually arrives by email within a few days, sometimes up to 30. Upload the ZIP as-is, or the{' '}
              <code>Streaming_History_Audio_*.json</code> files inside it. Re-importing is safe because duplicate plays are skipped.
            </p>
            <PendingForm
              action={routes.data.upload.href()}
              encType="multipart/form-data"
              class="mt-5 grid gap-3"
              label="Import"
              pendingLabel="Importing…"
            >
              <label class="grid cursor-pointer place-items-center gap-1 rounded-xl border border-dashed border-white/15 bg-white/[0.02] px-4 py-8 text-center text-sm text-ink-400 transition hover:border-brand-400/60 hover:bg-brand-500/5">
                <span class="font-medium text-ink-50">Choose my_spotify_data.zip or JSON files</span>
                <span class="text-xs">Extended (with track URIs) or the basic 1-year account data</span>
                <input
                  type="file"
                  name="files"
                  multiple
                  accept=".zip,.json,application/zip,application/json"
                  class="mt-3 text-xs file:mr-3 file:rounded-full file:border-0 file:bg-white/10 file:px-3 file:py-1.5 file:text-ink-50"
                />
              </label>
            </PendingForm>
            <p class="mt-3 text-xs text-ink-500">
              Prefer the terminal? <code>bun run import ~/Downloads/my_spotify_data.zip</code>
            </p>
          </section>

          <section class="card p-6">
            <p class="eyebrow">Step 2</p>
            <h2 class="mt-1 text-lg font-semibold">Keep it current</h2>
            <p class="mt-2 text-sm text-ink-400">
              While the server is running, <code>Bun.cron</code> polls recently-played on <code>{syncCron}</code>. Spotify keeps
              only your last 50 plays, so if you play more than 50 songs between runs, the extra plays can't be recovered. Synced plays also record which
              playlist or album you were listening from.
            </p>
            <dl class="mt-5 grid grid-cols-2 gap-3 text-sm">
              <div class="rounded-xl bg-white/[0.03] p-3">
                <dt class="text-xs text-ink-400">Last synced</dt>
                <dd class="mt-0.5 font-medium">{user.lastSyncedAt ? formatRelative(user.lastSyncedAt) : 'Never'}</dd>
              </div>
              <div class="rounded-xl bg-white/[0.03] p-3">
                <dt class="text-xs text-ink-400">Newest synced play</dt>
                <dd class="mt-0.5 font-medium">{user.syncCursor ? formatRelative(user.syncCursor) : '—'}</dd>
              </div>
            </dl>
            <PendingForm action={routes.data.sync.href()} class="mt-5" buttonClass="btn-ghost" label="Sync now" pendingLabel="Syncing…" />
          </section>
        </div>

        {coverage.total > 0 ? (
          <section class="card mt-4 grid gap-6 p-6 md:grid-cols-[1fr_1.2fr]">
            <div>
              <p class="eyebrow">Step 3</p>
              <h2 class="mt-1 text-lg font-semibold">Artwork &amp; metadata</h2>
              <p class="mt-2 text-sm text-ink-400">
                The export has names but no album art, artist photos, or ISRCs. Album art for every track comes from Spotify's
                public link-preview service, which isn't limited. Artist photos and ISRCs need the Web API, which allows this app
                a few hundred lookups a day, so they fill in gradually, most-played first, and pause until the daily reset when
                the limit is reached.
              </p>
              <PendingForm
                action={routes.data.enrich.href()}
                class="mt-4"
                buttonClass="btn-ghost"
                label="Fetch more now"
                pendingLabel="Starting…"
              />
            </div>
            <EnrichProgress
              statusUrl={routes.data.enrichStatus.href()}
              initial={{
                status: {
                  running: enrichment.running,
                  phase: enrichment.phase,
                  tracks: enrichment.tracks,
                  artists: enrichment.artists,
                  error: enrichment.error,
                },
                metadata,
              }}
            />
          </section>
        ) : null}

        {imports.length > 0 ? (
          <section class="card mt-4 p-6">
            <h2 class="mb-3 font-semibold">Import log</h2>
            <table class="w-full text-left text-sm">
              <thead class="text-xs text-ink-400">
                <tr>
                  <th class="py-2 font-medium">File</th>
                  <th class="py-2 text-right font-medium">Rows</th>
                  <th class="py-2 text-right font-medium">New plays</th>
                  <th class="py-2 text-right font-medium">When</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-white/5 tabular-nums">
                {imports.map((entry) => (
                  <tr key={entry.id}>
                    <td class="py-2 font-mono text-xs">{entry.filename}</td>
                    <td class="py-2 text-right">{formatNumber(entry.rowsRead)}</td>
                    <td class="py-2 text-right">{formatNumber(entry.rowsInserted)}</td>
                    <td class="py-2 text-right text-ink-400">{formatRelative(entry.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : null}
      </AppShell>
    )
  }
}
