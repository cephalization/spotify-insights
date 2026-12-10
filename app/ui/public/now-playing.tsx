import { clientEntry, on, ref, type Handle, type RemixNode } from 'remix/component'

import type { NowPlayingPayload } from '../../actions/now-playing/controller.tsx'
import type { CommandResult, NowPlaying, TrackStory } from '../../lib/now-playing.ts'
import { routes } from '../../routes.ts'
import { QueueButton, QUEUE_URI_ATTRIBUTE } from './queue-button.tsx'

// A floating badge with what you're playing on Spotify (or played last). It polls the server, which
// polls Spotify at most every few seconds per user however many tabs are open. Clicking it morphs the
// badge into a full-screen player with your history with the song (a same-document view transition
// moves the cover art and the panel between the two).

// Module state outlives the island when a client navigation re-renders the page shell.
let shared: { payload: NowPlayingPayload | null; story: TrackStory | null; open: boolean } = { payload: null, story: null, open: false }

const WEEKDAYS = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays']

// ---- formatting (browser time zone) ---------------------------------------------------------

const whole = new Intl.NumberFormat()
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

function clock(ms: number) {
  let seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function date(ms: number) {
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/** A YYYY-MM-DD local day (already in the user's zone) or YYYY-MM month. */
function calendar(value: string) {
  let [year, month, day] = value.split('-').map(Number)
  let at = new Date(Date.UTC(year!, (month ?? 1) - 1, day ?? 1))
  return at.toLocaleDateString(undefined, {
    timeZone: 'UTC',
    year: 'numeric',
    month: month ? (day ? 'short' : 'long') : undefined,
    day: day ? 'numeric' : undefined,
  })
}

function span(ms: number) {
  let days = Math.abs(ms) / 86_400_000
  if (days >= 365) return pluralize(Math.floor(days / 365.25), 'year')
  if (days >= 60) return pluralize(Math.floor(days / 30.44), 'month')
  if (days >= 14) return pluralize(Math.floor(days / 7), 'week')
  if (days >= 1) return pluralize(Math.floor(days), 'day')
  let hours = Math.abs(ms) / 3_600_000
  return hours >= 1 ? pluralize(Math.floor(hours), 'hour') : pluralize(Math.max(1, Math.floor(Math.abs(ms) / 60_000)), 'minute')
}

function ago(ms: number, now: number) {
  let seconds = (ms - now) / 1000
  if (Math.abs(seconds) < 60) return 'just now'
  for (let [unit, size] of [['year', 31_557_600], ['month', 2_629_800], ['week', 604_800], ['day', 86_400], ['hour', 3_600], ['minute', 60]] as const) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit)
  }
  return 'just now'
}

function pluralize(count: number, noun: string) {
  return `${whole.format(count)} ${noun}${count === 1 ? '' : 's'}`
}

function ordinal(n: number) {
  let rules = new Intl.PluralRules(undefined, { type: 'ordinal' })
  let suffix = { one: 'st', two: 'nd', few: 'rd', other: 'th', zero: 'th', many: 'th' }[rules.select(n)]
  return `${whole.format(n)}${suffix}`
}

function hourLabel(hour: number) {
  return `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`
}

function hours(ms: number) {
  let minutes = Math.round(ms / 60_000)
  return minutes < 60 ? pluralize(minutes, 'minute') : `${whole.format(Math.round((minutes / 60) * 10) / 10)} hours`
}

/** Spotify release dates come as YYYY, YYYY-MM or YYYY-MM-DD. */
function releaseInstant(value: string) {
  let [year, month, day] = value.split('-').map(Number)
  return Date.UTC(year!, (month ?? 1) - 1, day ?? 1)
}

function spotifyUrl(uri: string | null | undefined, query: string) {
  let match = uri?.match(/^spotify:(track|album|artist|playlist):([A-Za-z0-9]+)$/)
  return match ? `https://open.spotify.com/${match[1]}/${match[2]}` : `https://open.spotify.com/search/${encodeURIComponent(query)}`
}

function prefersReducedMotion() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches
}

// ---- small pieces ---------------------------------------------------------------------------

function Cover(handle: Handle<{ src: string | null; class: string; transition?: boolean }>) {
  return () => {
    let { src, transition } = handle.props
    let name = transition ? ' [view-transition-name:np-art]' : ''
    return src ? (
      <img src={src} alt="" decoding="async" class={`${handle.props.class} object-cover${name}`} />
    ) : (
      <span class={`${handle.props.class} grid place-items-center bg-ink-800 text-ink-500${name}`}>♪</span>
    )
  }
}

/** Three bouncing bars while playing; flat when paused. */
function Equalizer(handle: Handle<{ playing: boolean }>) {
  return () => (
    <span class="flex h-3 items-end gap-[2px]" aria-hidden="true">
      {[0, 1, 2].map((bar) => (
        // Full height, squashed with scaleY: a compositor-only animation (no layout per frame).
        <span
          key={bar}
          class={`h-3 w-[3px] origin-bottom rounded-full bg-brand-400 ${handle.props.playing ? 'animate-eq' : 'scale-y-25'}`}
          style={handle.props.playing ? { animationDelay: `${bar * -0.35}s` } : undefined}
        />
      ))}
    </span>
  )
}

function Card(handle: Handle<{ label: string; index: number; class?: string; children?: RemixNode }>) {
  return () => (
    <section
      class={`animate-rise rounded-2xl border border-white/8 bg-ink-900/40 p-5 ${handle.props.class ?? ''}`}
      style={{ animationDelay: `${220 + handle.props.index * 50}ms` }}
    >
      <h3 class="eyebrow mb-3">{handle.props.label}</h3>
      {handle.props.children}
    </section>
  )
}

function Big(handle: Handle<{ children?: RemixNode }>) {
  return () => <p class="font-display text-3xl font-bold tracking-tight tabular-nums">{handle.props.children}</p>
}

function Line(handle: Handle<{ children?: RemixNode }>) {
  return () => <p class="mt-1 text-sm text-ink-400">{handle.props.children}</p>
}

/** Plays per month as a filled area, oldest to newest. */
function Sparkline(handle: Handle<{ values: number[] }>) {
  return () => {
    let { values } = handle.props
    if (values.length < 2) return null
    let max = Math.max(...values, 1)
    let step = 100 / (values.length - 1)
    let points = values.map((value, index) => `${(index * step).toFixed(2)},${(30 - (value / max) * 28).toFixed(2)}`)
    return (
      <svg viewBox="0 0 100 30" preserveAspectRatio="none" class="mt-4 h-12 w-full" aria-hidden="true">
        <defs>
          <linearGradient id="np-spark" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="var(--color-brand-400)" stop-opacity="0.45" />
            <stop offset="1" stop-color="var(--color-brand-400)" stop-opacity="0" />
          </linearGradient>
        </defs>
        <path d={`M0,30 L${points.join(' L')} L100,30 Z`} fill="url(#np-spark)" />
        <path d={`M${points.join(' L')}`} fill="none" stroke="var(--color-brand-400)" stroke-width="1.2" vector-effect="non-scaling-stroke" />
      </svg>
    )
  }
}

function HourBars(handle: Handle<{ hours: number[] }>) {
  return () => {
    let max = Math.max(...handle.props.hours, 1)
    return (
      <div class="mt-4">
        <div class="flex h-14 items-end gap-[3px]" aria-hidden="true">
          {handle.props.hours.map((value, hour) => (
            <span
              key={hour}
              title={`${hourLabel(hour)}: ${value}`}
              class="flex-1 rounded-sm bg-accent-400/70"
              style={{ height: `${Math.max(4, (value / max) * 100)}%`, opacity: value ? 1 : 0.25 }}
            />
          ))}
        </div>
        <div class="mt-1 flex justify-between text-[10px] text-ink-500">
          <span>12 AM</span>
          <span>6 AM</span>
          <span>12 PM</span>
          <span>6 PM</span>
          <span>12 AM</span>
        </div>
      </div>
    )
  }
}

/**
 * The fill runs as one CSS animation over the whole song, started part-way through with a negative
 * delay, so the browser moves it without any JavaScript. Callers key it on the poll so each fresh
 * sample restarts it from the right spot; pausing just pauses the animation.
 */
function ProgressFill(handle: Handle<{ progressMs: number; durationMs: number; playing: boolean; class: string }>) {
  // Fixed at mount: the animation's clock started then. Changing the delay later would make it jump.
  let progressMs = handle.props.progressMs
  return () => {
    let { durationMs, playing } = handle.props
    return (
      <span
        class={`block h-full origin-left animate-np-progress bg-brand-400 ${handle.props.class}`}
        style={{
          animationDuration: `${durationMs}ms`,
          animationDelay: `${-Math.min(progressMs, durationMs)}ms`,
          animationPlayState: playing ? 'running' : 'paused',
        }}
      />
    )
  }
}

/** mm:ss that advances by itself; only this text re-renders each second. */
function Clock(handle: Handle<{ progressMs: number; durationMs: number; playing: boolean }>) {
  let startedAt = Date.now()
  let progressMs = handle.props.progressMs
  let interval = setInterval(() => handle.update(), 1000)
  handle.signal.addEventListener('abort', () => clearInterval(interval))
  return () => {
    let { durationMs, playing } = handle.props
    let at = Math.min(progressMs + (playing ? Date.now() - startedAt : 0), durationMs)
    return <span>{clock(at)}</span>
  }
}

// ---- player controls -----------------------------------------------------------------------------

type Action = 'play' | 'pause' | 'next' | 'previous'

const ICONS: Record<Action, string> = {
  play: 'M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z',
  pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z',
  next: 'M5 5.5v13a1 1 0 0 0 1.5.86L16 13.7V18h2V6h-2v4.3L6.5 4.64A1 1 0 0 0 5 5.5z',
  previous: 'M19 5.5v13a1 1 0 0 1-1.5.86L8 13.7V18H6V6h2v4.3l9.5-5.66A1 1 0 0 1 19 5.5z',
}

function Icon(handle: Handle<{ action: Action; class: string }>) {
  return () => (
    <svg viewBox="0 0 24 24" class={handle.props.class} fill="currentColor" aria-hidden="true">
      <path d={ICONS[handle.props.action]} />
    </svg>
  )
}

const LABELS: Record<Action, string> = { play: 'Play', pause: 'Pause', next: 'Next track', previous: 'Previous track' }

function ControlButton(handle: Handle<{ action: Action; primary?: boolean; busy: boolean; onCommand: (action: Action) => void }>) {
  return () => {
    let { action, primary, busy, onCommand } = handle.props
    return (
      <button
        type="button"
        aria-label={LABELS[action]}
        title={LABELS[action]}
        aria-busy={busy ? 'true' : undefined}
        class={
          primary
            ? 'grid size-14 place-items-center rounded-full bg-ink-50 text-ink-950 shadow-lg shadow-black/40 transition hover:scale-105 active:scale-95 aria-busy:opacity-70'
            : 'grid size-11 place-items-center rounded-full text-ink-200 transition hover:bg-white/10 hover:text-ink-50 active:scale-95 aria-busy:opacity-50'
        }
        mix={on('click', (event) => {
          event.stopPropagation()
          onCommand(action)
        })}
      >
        <Icon action={action} class={primary ? 'size-6' : 'size-5'} />
      </button>
    )
  }
}

/** The progress bar; clicking (or arrow keys) seeks when playback can be controlled. */
function SeekBar(handle: Handle<{ durationMs: number; elapsedMs: number; enabled: boolean; onSeek: (positionMs: number) => void; children?: RemixNode }>) {
  return () => {
    let { durationMs, elapsedMs, enabled, onSeek } = handle.props
    let bar = <div class="h-1 overflow-hidden rounded-full bg-white/10 transition-[height] group-hover/seek:h-1.5">{handle.props.children}</div>
    if (!enabled) return bar
    return (
      <div
        role="slider"
        tabIndex={0}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.round(durationMs / 1000)}
        aria-valuenow={Math.round(elapsedMs / 1000)}
        aria-valuetext={`${clock(elapsedMs)} of ${clock(durationMs)}`}
        class="group/seek -my-2 cursor-pointer py-2"
        mix={[
          on('click', (event) => {
            let rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
            onSeek(Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * durationMs)
          }),
          on('keydown', (event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            onSeek(Math.min(durationMs, Math.max(0, elapsedMs + (event.key === 'ArrowRight' ? 10_000 : -10_000))))
          }),
        ]}
      >
        {bar}
      </div>
    )
  }
}

function percent(share: number) {
  return share >= 0.995 ? '100%' : share < 0.01 ? 'under 1%' : `${Math.round(share * 100)}%`
}

/** This song against everything else you've played by the artist. */
function ArtistSongsCard(handle: Handle<{ artist: string; songs: TrackStory['artistSongs'] & {}; index: number }>) {
  return () => {
    let { artist, songs, index } = handle.props
    let headline =
      songs.total === 1
        ? `The only ${artist} song you've ever played`
        : songs.oneSongArtist
          ? `${percent(songs.share)} of everything you've played by ${artist}`
          : songs.rank === 1
            ? `Your favorite ${artist} song`
            : `#${songs.rank} of the ${whole.format(songs.total)} ${artist} songs you've played`
    let favorite = songs.rank !== 1 ? songs.top[0] : null
    let max = Math.max(...songs.top.map((song) => song.plays), 1)
    let notes = [
      songs.total > 1 && !songs.oneSongArtist ? `${percent(songs.share)} of your ${pluralize(songs.artistPlays, 'play')} of them` : null,
      songs.oneSongArtist && songs.total > 1 ? `The other ${pluralize(songs.total - 1, 'song')} share the rest` : null,
      songs.playedOnce > 0 && songs.total > 1 ? `${whole.format(songs.playedOnce)} of their songs you've played just once` : null,
    ].filter(Boolean)

    return (
      <Card label="Among their songs" index={index} class="sm:col-span-2">
        <p class="font-display text-xl font-bold text-balance">{headline}</p>
        {notes.length ? <Line>{notes.join(' · ')}</Line> : null}
        {favorite ? (
          <Line>
            Your favorite by them is <span class="text-ink-200">{favorite.name}</span> ({pluralize(favorite.plays, 'play')}).
          </Line>
        ) : null}
        {songs.oneSongArtist ? (
          <p class="mt-3 inline-flex items-center gap-2 rounded-full bg-accent-500/15 px-3 py-1 text-xs font-medium text-accent-400">
            One of your {whole.format(songs.oneSongArtists)} one-song artists
          </p>
        ) : null}
        {songs.total > 1 ? (
          <ol class="mt-4 space-y-1.5">
            {songs.top.map((song, position) => (
              <li key={`${song.name}-${position}`} class="group grid grid-cols-[minmax(0,14rem)_1fr_auto_auto] items-center gap-3 text-xs">
                <a
                  href={spotifyUrl(song.uri, `${song.name} ${artist}`)}
                  target="_blank"
                  rel="noreferrer"
                  class={`truncate hover:underline ${song.current ? 'font-semibold text-ink-50' : 'text-ink-400'}`}
                >
                  {song.current && songs.rank && songs.rank !== position + 1 ? `#${songs.rank} · ` : ''}
                  {song.name}
                </a>
                <span class="h-2 overflow-hidden rounded-full bg-white/5">
                  <span
                    class={`block h-full origin-left rounded-full ${song.current ? 'bg-brand-400' : 'bg-white/20'}`}
                    style={{ scale: `${song.plays / max} 1` }}
                  />
                </span>
                <span class={`w-14 text-right tabular-nums ${song.current ? 'text-ink-50' : 'text-ink-500'}`}>{whole.format(song.plays)}</span>
                {song.current ? <span class="size-7" /> : <QueueButton uri={song.uri} name={song.name} class="-my-1" />}
              </li>
            ))}
          </ol>
        ) : null}
      </Card>
    )
  }
}

// ---- the story ----------------------------------------------------------------------------------

function headline(nowPlaying: NowPlaying, story: TrackStory) {
  let live = nowPlaying.state === 'playing' || nowPlaying.state === 'paused'
  if (story.plays === 0) return live ? 'First time hearing this one. Enjoy it.' : "You haven't played this one all the way through yet."
  if (live) return `This is your ${ordinal(story.plays + 1)} listen.`
  return `You've played this ${pluralize(story.plays, 'time')}.`
}

function Stats(handle: Handle<{ nowPlaying: NowPlaying; story: TrackStory; onNavigate: () => void }>) {
  return () => {
    let { nowPlaying, story, onNavigate } = handle.props
    let track = nowPlaying.track!
    let now = Date.now()
    let index = 0
    let cards: RemixNode[] = []
    let live = nowPlaying.state === 'playing' || nowPlaying.state === 'paused'

    if (story.firstPlayed) {
      cards.push(
        <Card key="first" label="First heard" index={index++}>
          <Big>{date(story.firstPlayed)}</Big>
          <Line>
            {span(now - story.firstPlayed)} ago
            {story.firstContext ? (
              <>
                {' '}from{' '}
                <a href={spotifyUrl(story.firstContext.uri, story.firstContext.name)} target="_blank" rel="noreferrer" class="text-ink-200 hover:underline">
                  {story.firstContext.name}
                </a>
              </>
            ) : null}
          </Line>
        </Card>,
      )
    }

    if (story.plays > 0) {
      cards.push(
        <Card key="plays" label="Plays" index={index++}>
          <Big>{whole.format(story.plays)}</Big>
          <Line>
            {hours(story.ms)} on {pluralize(story.days, 'day')}
            {story.skipKnown >= 5 && story.skips > 0 ? ` · skipped ${Math.round((story.skips / story.skipKnown) * 100)}% of the time` : ''}
          </Line>
        </Card>,
      )
    }

    if (story.rank) {
      let top = (story.rank / Math.max(story.rankOf, 1)) * 100
      cards.push(
        <Card key="rank" label="All-time rank" index={index++}>
          <Big>#{whole.format(story.rank)}</Big>
          <Line>
            of {whole.format(story.rankOf)} songs you've played
            {top <= 10 ? ` · top ${top < 1 ? top.toFixed(1) : Math.ceil(top)}%` : ''}
          </Line>
        </Card>,
      )
    }

    if (track.uri && (story.inPlaylists || story.playlistIndexing)) {
      let lists = story.inPlaylists ?? []
      cards.push(
        <Card key="playlists" label="In your playlists" index={index++}>
          {story.inPlaylists ? (
            <>
              <Big>{lists.length}</Big>
              {lists.length ? (
                <ul class="mt-3 flex flex-wrap gap-1.5">
                  {lists.slice(0, 8).map((playlist) => (
                    <li key={playlist.uri}>
                      <a
                        href={spotifyUrl(playlist.uri, playlist.name)}
                        target="_blank"
                        rel="noreferrer"
                        class="block max-w-48 truncate rounded-full bg-white/8 px-2.5 py-1 text-xs text-ink-200 hover:bg-white/15"
                      >
                        {playlist.name}
                      </a>
                    </li>
                  ))}
                  {lists.length > 8 ? <li class="px-1 py-1 text-xs text-ink-400">+{lists.length - 8} more</li> : null}
                </ul>
              ) : (
                <Line>Not in any playlist you own yet.</Line>
              )}
            </>
          ) : (
            <Line>
              <span class="inline-flex items-center gap-2">
                <span class="size-2 animate-pulse rounded-full bg-brand-400" />
                Reading your playlists…
              </span>
            </Line>
          )}
        </Card>,
      )
    }

    if (story.releaseDate) {
      let released = releaseInstant(story.releaseDate)
      let lag = story.firstPlayed ? story.firstPlayed - released : null
      cards.push(
        <Card key="released" label="Released" index={index++}>
          <Big>{calendar(story.releaseDate)}</Big>
          <Line>
            {released > now ? 'Not out yet. ' : `${span(now - released)} old. `}
            {lag === null
              ? null
              : lag < 0
                ? 'You heard it before this release came out.'
                : lag < 7 * 86_400_000
                  ? 'You were there the week it came out.'
                  : `You found it ${span(lag)} after release.`}
          </Line>
        </Card>,
      )
    }

    if (story.artist) {
      let artist = story.artist
      cards.push(
        <Card key="artist" label="The artist" index={index++} class="sm:col-span-2">
          <div class="flex items-center gap-4">
            {artist.imageUrl ? <img src={artist.imageUrl} alt="" class="size-16 shrink-0 rounded-full object-cover" /> : null}
            <div class="min-w-0">
              <a
                href={routes.explore.artist.href({ name: artist.name })}
                class="block truncate font-display text-xl font-bold hover:text-brand-300 hover:underline"
                mix={on('click', onNavigate)}
              >
                {artist.name}
              </a>
              <p class="text-sm text-ink-400">
                Your #{whole.format(artist.rank)} artist · {pluralize(artist.plays, 'play')} · {pluralize(story.artistSongs?.total ?? artist.tracks, 'song')}
              </p>
            </div>
          </div>
          <p class="mt-3 text-sm text-ink-200">
            You first heard {artist.name} {span(now - artist.firstPlayed)} ago, on {date(artist.firstPlayed)}, with{' '}
            <a href={spotifyUrl(artist.firstTrackUri, `${artist.firstTrack} ${artist.name}`)} target="_blank" rel="noreferrer" class="font-medium hover:underline">
              {artist.firstTrack}
            </a>
            .
          </p>
          {artist.genres.length ? <p class="mt-2 text-xs text-ink-500">{artist.genres.slice(0, 4).join(' · ')}</p> : null}
        </Card>,
      )
    }

    if (story.artistSongs && story.artist && story.plays > 0) {
      cards.push(<ArtistSongsCard key="among" artist={story.artist.name} songs={story.artistSongs} index={index++} />)
    }

    if (story.peakMonth && story.plays >= 3) {
      cards.push(
        <Card key="peak" label="Peak" index={index++}>
          <Big>{calendar(story.peakMonth.key)}</Big>
          <Line>
            {pluralize(story.peakMonth.plays, 'play')} that month
            {story.bestDay && story.bestDay.plays > 1 ? ` · ${story.bestDay.plays} in one day on ${calendar(story.bestDay.day)}` : ''}
            {story.longestStreak > 2 ? ` · ${story.longestStreak} days in a row` : ''}
          </Line>
          <Sparkline values={story.months.map((month) => month.plays)} />
        </Card>,
      )
    }

    if (story.plays >= 3) {
      let peakHour = story.hours.indexOf(Math.max(...story.hours))
      let peakDay = story.weekdays.indexOf(Math.max(...story.weekdays))
      cards.push(
        <Card key="when" label="When you play it" index={index++}>
          <p class="text-lg font-semibold">
            Around {hourLabel(peakHour)}, mostly on {WEEKDAYS[peakDay]}
          </p>
          <HourBars hours={story.hours} />
        </Card>,
      )
    }

    if (story.plays > 0) {
      cards.push(
        <Card key="lately" label="Lately" index={index++}>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <Big>{whole.format(story.last30Days)}</Big>
              <Line>in the last 30 days</Line>
            </div>
            <div>
              <Big>{whole.format(story.thisYear)}</Big>
              <Line>this year</Line>
            </div>
          </div>
          {live && story.lastPlayed ? <Line>Before this, last played {ago(story.lastPlayed, now)}.</Line> : null}
        </Card>,
      )
    }

    if (story.album && track.album) {
      cards.push(
        <Card key="album" label="The album" index={index++}>
          <a href={spotifyUrl(track.albumUri, `${track.album} ${track.artist}`)} target="_blank" rel="noreferrer" class="block truncate text-lg font-semibold hover:underline">
            {track.album}
          </a>
          <Line>
            {pluralize(story.album.plays, 'play')} across {pluralize(story.album.tracksHeard, 'song')} you've heard from it
          </Line>
        </Card>,
      )
    }

    if (story.playedFrom.length) {
      cards.push(
        <Card key="from" label="Played from" index={index++}>
          <ul class="space-y-1.5 text-sm">
            {story.playedFrom.map((context) => (
              <li key={context.uri} class="flex items-baseline justify-between gap-3">
                <a href={spotifyUrl(context.uri, context.name)} target="_blank" rel="noreferrer" class="truncate text-ink-200 hover:underline">
                  {context.name}
                </a>
                <span class="shrink-0 text-xs text-ink-400 tabular-nums">{pluralize(context.plays, 'play')}</span>
              </li>
            ))}
          </ul>
          {story.playedFromCount > story.playedFrom.length ? <Line>and {story.playedFromCount - story.playedFrom.length} more</Line> : null}
        </Card>,
      )
    }

    return (
      <div>
        <p class="animate-rise mb-6 font-display text-2xl font-semibold text-ink-200 sm:text-3xl" style={{ animationDelay: '80ms' }}>
          {headline(nowPlaying, story)}
        </p>
        <div class="grid grid-flow-row-dense gap-4 sm:grid-cols-2 2xl:grid-cols-3">{cards}</div>
      </div>
    )
  }
}

// ---- the island -------------------------------------------------------------------------------

export const NowPlayingBadge = clientEntry(
  import.meta.url,
  function NowPlayingBadge(handle: Handle<{ statusUrl: string; initial: NowPlayingPayload; loginHref: string }>) {
    // A newer answer from an earlier mount wins over the server-rendered one.
    let payload = shared.payload && shared.payload.nowPlaying.sampledAt > handle.props.initial.nowPlaying.sampledAt ? shared.payload : handle.props.initial
    let story = shared.story
    let open = shared.open
    let receivedAt = Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    let closeButton: HTMLButtonElement | undefined
    /** Set while the open/close morph runs. */
    let settling: Promise<unknown> | null = null
    /** The player command in flight, if any. */
    let pending: string | null = null
    /** Bumped per command so a poll that started before it can't undo its optimistic state. */
    let commandSeq = 0
    let toasts: { id: number; text: string; error: boolean; reconnect: boolean }[] = []
    let toastId = 0

    function reconnectHref() {
      return `${handle.props.loginHref}?returnTo=${encodeURIComponent(location.pathname + location.search)}`
    }

    function toast(text: string, error = false, reconnect = false) {
      let id = ++toastId
      toasts = [...toasts, { id, text, error, reconnect }].slice(-3)
      handle.update()
      setTimeout(() => {
        toasts = toasts.filter((item) => item.id !== id)
        if (!handle.signal.aborted) handle.update()
      }, error ? 7000 : 3000)
    }

    async function send(fields: Record<string, string>): Promise<CommandResult> {
      let body = new FormData()
      for (let [key, value] of Object.entries(fields)) body.set(key, value)
      try {
        let response = await fetch(routes.nowPlaying.command.href(), { method: 'POST', body, headers: { accept: 'application/json' } })
        if (!response.headers.get('content-type')?.includes('json')) return { ok: false, error: 'Your session expired. Reload the page.' }
        return (await response.json()) as CommandResult
      } catch {
        return { ok: false, error: "Couldn't reach the server." }
      }
    }

    /** Play/pause/skip/seek, shown optimistically, then confirmed by a poll shortly after. */
    async function command(fields: { action: string; uri?: string; positionMs?: string }) {
      if (pending) return
      pending = fields.action
      commandSeq++
      let nowPlaying = payload.nowPlaying
      if (fields.action === 'pause' || (fields.action === 'play' && !fields.uri)) {
        payload = { ...payload, nowPlaying: { ...nowPlaying, state: fields.action === 'pause' ? 'paused' : 'playing', progressMs: progress() } }
        receivedAt = Date.now()
      } else if (fields.action === 'seek') {
        payload = { ...payload, nowPlaying: { ...nowPlaying, progressMs: Number(fields.positionMs) } }
        receivedAt = Date.now()
      }
      save()
      handle.update()
      let result = await send(fields as Record<string, string>)
      pending = null
      if (!result.ok) toast(result.error, true, result.reconnect ?? false)
      handle.update()
      // Spotify takes a moment to reflect a command (even a refused one may have half-applied);
      // then show the truth, which also undoes the optimistic state if it was wrong.
      schedule(700)
    }

    function onCommand(action: Action) {
      let track = payload.nowPlaying.track
      // Nothing live: "play" starts the last-played song, from where it was left if it was cut short.
      if (action === 'play' && payload.nowPlaying.state === 'recent' && track?.uri) {
        let at = payload.nowPlaying.progressMs
        void command({ action, uri: track.uri, ...(at ? { positionMs: String(at) } : {}) })
      }
      else void command({ action })
    }

    async function queue(button: HTMLElement) {
      if (button.dataset.state === 'pending') return
      let name = button.dataset.queueName ?? 'Song'
      button.dataset.state = 'pending'
      let result = await send({ action: 'queue', uri: button.getAttribute(QUEUE_URI_ATTRIBUTE)! })
      if (result.ok) {
        button.dataset.state = 'done'
        toast(`Added “${name}” to your queue`)
        setTimeout(() => delete button.dataset.state, 2500)
      } else {
        delete button.dataset.state
        toast(result.error, true, result.reconnect ?? false)
      }
    }

    function save() {
      shared = { payload, story, open }
    }

    /** Progress as of now, advancing locally between polls. */
    function progress() {
      let { nowPlaying } = payload
      if (nowPlaying.progressMs === null) return null
      let elapsed = nowPlaying.state === 'playing' ? Date.now() - receivedAt : 0
      return Math.min(nowPlaying.progressMs + elapsed, nowPlaying.track?.durationMs ?? Infinity)
    }

    async function poll(options: { story?: boolean } = {}) {
      clearTimeout(timer)
      let wait = payload.pollMs
      let seq = commandSeq
      try {
        let url = new URL(handle.props.statusUrl, location.href)
        let have = story && story.key === payload.nowPlaying.track?.key ? story.key : ''
        if (have) url.searchParams.set('have', have)
        if (options.story) url.searchParams.set('story', '1')
        let response = await fetch(url, { signal: handle.signal, headers: { accept: 'application/json' } })
        if (response.ok && response.headers.get('content-type')?.includes('json')) {
          let next = (await response.json()) as NowPlayingPayload
          // A command ran meanwhile: this answer predates it, and the command schedules its own poll.
          if (seq !== commandSeq) return
          if (settling) await settling
          payload = next
          receivedAt = Date.now()
          if (payload.story) story = payload.story
          wait = payload.pollMs
          save()
          handle.update()
        } else {
          wait = 30_000
        }
      } catch {
        if (handle.signal.aborted) return
        wait = 15_000
      }
      schedule(wait)
    }

    function schedule(wait: number) {
      clearTimeout(timer)
      // A hidden tab doesn't poll; it catches up when shown again.
      if (handle.signal.aborted || document.visibilityState === 'hidden') return
      timer = setTimeout(() => void poll(), wait)
    }

    async function setOpen(next: boolean) {
      if (open === next || settling) return
      let change = async () => {
        open = next
        save()
        document.documentElement.style.overflow = open ? 'hidden' : ''
        await handle.update()
      }
      if (document.startViewTransition && !prefersReducedMotion()) {
        let transition = document.startViewTransition(change)
        // Keep the main thread quiet while the morph runs: polls wait for it to finish.
        settling = transition.finished.catch(() => {}).finally(() => (settling = null))
        await transition.updateCallbackDone
        closeButton?.focus()
        await settling
      } else {
        await change()
        closeButton?.focus()
      }
      // Plays sync every few minutes; show the latest numbers each time the player opens.
      if (open) void poll({ story: true })
    }

    /** Closing because a link inside is navigating away: no morph, the page is changing anyway. */
    function closeNow() {
      open = false
      save()
      document.documentElement.style.overflow = ''
      handle.update()
    }

    handle.queueTask(() => {
      let options = { signal: handle.signal }
      document.addEventListener(
        'visibilitychange',
        () => {
          if (document.visibilityState === 'visible') void poll()
          else clearTimeout(timer)
        },
        options,
      )
      window.addEventListener(
        'keydown',
        (event) => {
          if (event.key === 'Escape' && open) void setOpen(false)
          // Space toggles playback in the player, unless a control or field has focus.
          let target = event.target as HTMLElement | null
          if (event.key === ' ' && open && payload.nowPlaying.canControl && !target?.closest('button, a, input, textarea, select, [role=slider]')) {
            event.preventDefault()
            onCommand(payload.nowPlaying.state === 'playing' ? 'pause' : 'play')
          }
        },
        options,
      )
      // "Add to queue" buttons anywhere on the page (see queue-button.tsx).
      document.addEventListener(
        'click',
        (event) => {
          let button = (event.target as Element | null)?.closest<HTMLElement>(`[${QUEUE_URI_ATTRIBUTE}]`)
          if (!button) return
          event.preventDefault()
          void queue(button)
        },
        options,
      )
      handle.signal.addEventListener('abort', () => {
        clearTimeout(timer)
        document.documentElement.style.overflow = ''
      })
      if (open) document.documentElement.style.overflow = 'hidden'
      void poll({ story: open })
    })

    function renderToasts() {
      return toasts.length ? (
          <ol class="pointer-events-none fixed right-4 bottom-24 z-[60] flex w-80 max-w-[calc(100vw-2rem)] flex-col items-end gap-2 sm:right-6 sm:bottom-28" aria-live="polite">
            {toasts.map((item) => (
              <li
                key={item.id}
                class={`pointer-events-auto animate-rise rounded-xl border px-4 py-2.5 text-sm shadow-xl shadow-black/40 backdrop-blur-xl ${
                  item.error ? 'border-amber-400/25 bg-ink-900/95 text-amber-100' : 'border-white/10 bg-ink-900/95 text-ink-50'
                }`}
              >
                {item.text}
                {item.reconnect ? (
                  <>
                    {' '}
                    <a data-rmx-document href={reconnectHref()} class="font-semibold underline">
                      Reconnect Spotify
                    </a>
                  </>
                ) : null}
              </li>
            ))}
          </ol>
        ) : null
    }

    return () => (
      // `contents`: no box of its own; the badge, player and toasts are all fixed-position.
      <div class="contents">
        {renderPlayer()}
        {renderToasts()}
      </div>
    )

    function renderPlayer() {
      let { nowPlaying } = payload
      let track = nowPlaying.track
      if (!track) return null
      let elapsed = progress()
      let playing = nowPlaying.state === 'playing'
      let live = playing || nowPlaying.state === 'paused'
      let status = playing ? 'Now playing' : nowPlaying.state === 'paused' ? 'Paused' : `Last played${nowPlaying.playedAt ? ` ${ago(nowPlaying.playedAt, Date.now())}` : ''}`

      let controllable = nowPlaying.canControl && (live || Boolean(track.uri))

      if (!open) {
        return (
          <div class="fixed right-4 bottom-4 z-40 flex w-80 max-w-[calc(100vw-2rem)] items-center gap-1 overflow-hidden rounded-2xl border border-white/10 bg-ink-900/85 p-2 shadow-2xl shadow-black/40 backdrop-blur-xl transition hover:-translate-y-0.5 hover:border-white/20 [view-transition-name:np-shell] sm:right-6 sm:bottom-6">
            <button
              type="button"
              aria-label={`${status}: ${track.name} by ${track.artists}. Open player`}
              class="flex min-w-0 flex-1 items-center gap-3 rounded-xl pr-2 text-left"
              mix={on('click', () => void setOpen(true))}
            >
              <Cover src={track.imageUrl} class="size-12 shrink-0 rounded-xl" transition />
              <span class="min-w-0 flex-1">
                <span class="flex items-center gap-1.5 text-[10px] font-semibold tracking-[0.12em] text-ink-400 uppercase">
                  {live ? <Equalizer playing={playing} /> : null}
                  <span class="truncate">{status}</span>
                </span>
                <span class="block truncate text-sm font-semibold">{track.name}</span>
                <span class="block truncate text-xs text-ink-400">{track.artists}</span>
              </span>
            </button>
            {controllable ? (
              <ControlButton action={playing ? 'pause' : 'play'} busy={pending !== null} onCommand={onCommand} />
            ) : null}
            {elapsed !== null && track.durationMs ? (
              <span class="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-white/5">
                <ProgressFill key={receivedAt} progressMs={elapsed} durationMs={track.durationMs} playing={playing} class="" />
              </span>
            ) : null}
          </div>
        )
      }

      let year = track.releaseDate?.slice(0, 4)
      return (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${track.name} by ${track.artists}`}
          class="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-ink-950 [view-transition-name:np-shell]"
        >
          {/* Blurred cover as the backdrop. */}
          <div class="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
            {/* Blur cost grows with pixel area, so blur a quarter-size copy and scale it up: same look. */}
            {track.imageUrl ? (
              <img src={track.imageUrl} alt="" class="absolute top-[-6%] left-[-6%] h-[28%] w-[28%] origin-top-left scale-[4] object-cover opacity-40 blur-lg saturate-150" />
            ) : null}
            <div class="absolute inset-0 bg-gradient-to-b from-ink-950/40 via-ink-950/70 to-ink-950" />
          </div>

          <div class="relative mx-auto grid min-h-full w-full max-w-[110rem] gap-10 px-5 py-6 sm:px-10 sm:py-10 lg:grid-cols-[minmax(18rem,30rem)_1fr] lg:gap-14 xl:px-16">
            <button
              type="button"
              aria-label="Close player"
              class="fixed top-4 right-4 z-10 grid size-11 place-items-center rounded-full border border-white/10 bg-ink-900/70 text-ink-200 backdrop-blur hover:bg-ink-800 hover:text-ink-50 sm:top-6 sm:right-6"
              mix={[on('click', () => void setOpen(false)), ref((node) => (closeButton = node))]}
            >
              <svg viewBox="0 0 24 24" class="size-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>

            <div class="lg:sticky lg:top-10 lg:self-start">
              <Cover src={track.imageUrl} class="aspect-square w-full max-w-md rounded-3xl shadow-2xl shadow-black/60 lg:max-w-none" transition />
              <p class="mt-6 flex items-center gap-2 text-xs font-semibold tracking-[0.14em] text-ink-400 uppercase">
                {live ? <Equalizer playing={playing} /> : null}
                {status}
                {nowPlaying.context ? (
                  <span class="truncate normal-case tracking-normal text-ink-400">
                    · from{' '}
                    <a href={spotifyUrl(nowPlaying.context.uri, nowPlaying.context.name)} target="_blank" rel="noreferrer" class="text-ink-200 hover:underline">
                      {nowPlaying.context.name}
                    </a>
                  </span>
                ) : null}
              </p>
              <h2 class="mt-2 font-display text-4xl font-bold tracking-tight text-balance sm:text-5xl">{track.name}</h2>
              <p class="mt-2 text-lg text-ink-200">
                <a href={routes.explore.artist.href({ name: track.artist })} class="hover:text-brand-300 hover:underline" mix={on('click', closeNow)}>
                  {track.artists}
                </a>
              </p>
              {track.album ? (
                <p class="mt-1 text-sm text-ink-400">
                  {track.album}
                  {year ? ` · ${year}` : ''}
                </p>
              ) : null}

              {elapsed !== null && track.durationMs ? (
                <div class="mt-6">
                  <SeekBar
                    durationMs={track.durationMs}
                    elapsedMs={elapsed}
                    enabled={controllable && live}
                    onSeek={(positionMs) => void command({ action: 'seek', positionMs: String(Math.round(positionMs)) })}
                  >
                    <ProgressFill key={receivedAt} progressMs={elapsed} durationMs={track.durationMs} playing={playing} class="rounded-full" />
                  </SeekBar>
                  <div class="mt-1.5 flex justify-between text-xs text-ink-400 tabular-nums">
                    <Clock key={receivedAt} progressMs={elapsed} durationMs={track.durationMs} playing={playing} />
                    <span>{clock(track.durationMs)}</span>
                  </div>
                </div>
              ) : null}

              {controllable ? (
                <div class="mt-5 flex items-center justify-center gap-4">
                  {live ? <ControlButton action="previous" busy={pending === 'previous'} onCommand={onCommand} /> : null}
                  <ControlButton action={playing ? 'pause' : 'play'} primary busy={pending === 'play' || pending === 'pause'} onCommand={onCommand} />
                  {live ? <ControlButton action="next" busy={pending === 'next'} onCommand={onCommand} /> : null}
                </div>
              ) : null}
              {nowPlaying.device && live ? (
                <p class="mt-3 flex items-center justify-center gap-1.5 text-xs text-brand-300">
                  <svg viewBox="0 0 24 24" class="size-3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                    <path d="M4 6h16v10H4zM8 20h8M12 16v4" />
                  </svg>
                  Playing on {nowPlaying.device.name}
                </p>
              ) : null}

              <div class="mt-6 flex flex-wrap gap-2">
                <a href={spotifyUrl(track.uri, `${track.name} ${track.artist}`)} target="_blank" rel="noreferrer" class={controllable ? 'btn-ghost' : 'btn-primary'}>
                  Open in Spotify
                </a>
              </div>
              {nowPlaying.live === 'ok' && !nowPlaying.canControl ? (
                <p class="mt-4 text-sm text-ink-400">
                  <a data-rmx-document href={reconnectHref()} class="font-semibold text-ink-200 underline">
                    Reconnect Spotify
                  </a>{' '}
                  to control playback and add songs to your queue from here.
                </p>
              ) : null}

              {nowPlaying.live === 'reconnect' ? (
                <p class="mt-6 rounded-xl border border-amber-400/25 bg-amber-400/5 px-4 py-3 text-sm text-amber-100">
                  Showing your last play.{' '}
                  {/* data-rmx-document: login redirects off-site to Spotify, so it must be a full page load. */}
                  <a data-rmx-document href={reconnectHref()} class="font-semibold underline">
                    Reconnect Spotify
                  </a>{' '}
                  to see what's playing live.
                </p>
              ) : nowPlaying.live === 'paused' ? (
                <p class="mt-6 text-sm text-ink-400">Spotify's rate limit has paused live updates for a bit. Showing your last play.</p>
              ) : nowPlaying.live === 'error' ? (
                <p class="mt-6 text-sm text-ink-400">Couldn't reach Spotify just now. Showing your last play.</p>
              ) : null}
            </div>

            <div class="pb-10 lg:pt-2">
              {story && story.key === track.key ? (
                <Stats nowPlaying={nowPlaying} story={story} onNavigate={closeNow} />
              ) : (
                <p class="flex items-center gap-2 text-ink-400">
                  <span class="size-2 animate-pulse rounded-full bg-brand-400" />
                  Looking through your history…
                </p>
              )}
            </div>
          </div>
        </div>
      )
    }
  },
)
