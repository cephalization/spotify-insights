import { getArtistProfile, fillMonths } from './artist.ts'
import { largeCover } from './artwork.ts'
import { memo } from './cache.ts'
import { upsertTrack } from './catalog.ts'
import { db } from './db.ts'
import { ensurePlaylistIndex, playlistIndexStatus, playlistsContaining } from './playlist-index.ts'
import { createSpotifyClient, pickImage, SpotifyApiError, SpotifyAuthError, SpotifyQuotaError, type SpotifyClient } from './spotify/client.ts'
import { NOW_PLAYING_SCOPE, PLAYBACK_CONTROL_SCOPE, PLAYBACK_STATE_SCOPE } from './spotify/provider.ts'
import type { CurrentlyPlaying, PlaybackState, SpotifyTrack } from './spotify/types.ts'
import { MIN_STREAM_MS } from './stats.ts'
import { userTimeZone } from './timezone.ts'
import { getUserTokens } from './users.ts'

// The floating now-playing badge. Spotify's Web API has no push channel for playback, so the badge polls
// this server, and the server polls Spotify's currently-playing endpoint at most once per LIVE_TTL_MS per
// user, however many tabs are open. When nothing is playing (or live data isn't available) the badge
// falls back to the last play in the local log. The per-song "story" is computed from the local log
// only, so it costs no API requests.

/** How long one currently-playing answer is reused. The badge polls a little slower than this. */
export const LIVE_TTL_MS = 4_000
/** After a network error, wait a bit longer before asking Spotify again. */
const ERROR_TTL_MS = 15_000

export type LiveStatus = 'ok' | 'reconnect' | 'unavailable' | 'paused' | 'error'

export interface NowPlayingTrack {
  /** Identifies the song across polls: the URI, or name|artist for plays without one. */
  key: string
  uri: string | null
  name: string
  /** Every credited artist, for display. */
  artists: string
  /** The artist the play log files this song under (the first one). */
  artist: string
  album: string | null
  albumUri: string | null
  imageUrl: string | null
  durationMs: number | null
  releaseDate: string | null
}

export interface NowPlaying {
  /** playing/paused come from Spotify live; recent is the newest play in the log; empty is no plays at all. */
  state: 'playing' | 'paused' | 'recent' | 'empty'
  track: NowPlayingTrack | null
  progressMs: number | null
  /** Server time at which progressMs was sampled, so the browser can advance the bar on its own. */
  sampledAt: number
  /** When a `recent` play ended. */
  playedAt: number | null
  context: { name: string; uri: string } | null
  live: LiveStatus
  /** The Spotify Connect device it's playing on, when the token can read it. */
  device: { name: string; type: string } | null
  /** The token has the player-control scope (Premium is still checked by Spotify per command). */
  canControl: boolean
}

interface LiveEntry {
  fetchedAt: number
  ttl: number
  value: CurrentlyPlaying | PlaybackState | null
  live: LiveStatus
  canControl: boolean
}

const liveCache = new Map<string, LiveEntry>()
const inFlight = new Map<string, Promise<LiveEntry>>()

/** For tests. */
export function resetNowPlayingCache() {
  liveCache.clear()
  inFlight.clear()
}

async function fetchLive(userId: string, client: SpotifyClient): Promise<LiveEntry> {
  let entry: LiveEntry = { fetchedAt: Date.now(), ttl: LIVE_TTL_MS, value: null, live: 'ok', canControl: false }
  try {
    let tokens = await getUserTokens(userId)
    if (!tokens) return { ...entry, live: 'unavailable', ttl: 60_000 }
    // Connected before the badge existed: don't spend a request on a guaranteed 401.
    if (tokens.scope && !tokens.scope.includes(NOW_PLAYING_SCOPE)) return { ...entry, live: 'reconnect', ttl: 60_000 }
    // Tokens without a recorded scope predate scope tracking; assume the current set.
    let has = (scope: string) => !tokens.scope || tokens.scope.includes(scope)
    entry.canControl = has(PLAYBACK_CONTROL_SCOPE)

    // Full playback state costs the same one request and adds the device name.
    entry.value = has(PLAYBACK_STATE_SCOPE) ? await client.playbackState() : await client.currentlyPlaying()
    entry.fetchedAt = Date.now()
    let item = entry.value?.item
    if (item?.type === 'track' && !item.is_local) {
      rememberTrack(item)
      rememberLive(userId, item, entry.value!, entry.fetchedAt)
    }
  } catch (error) {
    if (error instanceof SpotifyAuthError) return { ...entry, live: 'unavailable', ttl: 60_000 }
    if (error instanceof SpotifyApiError && (error.status === 401 || error.status === 403)) return { ...entry, live: 'reconnect', ttl: 60_000 }
    if (error instanceof SpotifyQuotaError) {
      let wait = error.until ? Math.max(error.until - Date.now(), ERROR_TTL_MS) : 60_000
      return { ...entry, live: 'paused', ttl: Math.min(wait, 10 * 60_000) }
    }
    console.warn(`[now-playing] ${userId}: ${(error as Error).message ?? error}`)
    return { ...entry, live: 'error', ttl: ERROR_TTL_MS }
  }
  return entry
}

/** The live answer, from cache when fresh. Concurrent callers for the same user share one request. */
function liveFor(userId: string, client?: SpotifyClient, now = Date.now()): Promise<LiveEntry> {
  let cached = liveCache.get(userId)
  if (cached && now - cached.fetchedAt < cached.ttl) return Promise.resolve(cached)
  let pending = inFlight.get(userId)
  if (pending) return pending
  pending = fetchLive(userId, client ?? createSpotifyClient(userId))
    .then((entry) => {
      liveCache.set(userId, entry)
      return entry
    })
    .finally(() => inFlight.delete(userId))
  inFlight.set(userId, pending)
  return pending
}

/** Store a live track's metadata (art, release date) unless it's already known, sparing the caches. */
function rememberTrack(track: SpotifyTrack) {
  let row = db
    .query<{ enriched: number | null; released: string | null }, [string]>(
      'SELECT enriched_at AS enriched, release_date AS released FROM tracks WHERE uri = ?',
    )
    .get(track.uri)
  if (!row?.enriched || !row.released) upsertTrack(track)
}

const rememberLiveQuery = db.query(
  `INSERT INTO last_live (user_id, track_uri, track_name, artist_name, context_uri, progress_ms, seen_at)
   VALUES ($user, $uri, $name, $artist, $context, $progress, $seen)
   ON CONFLICT (user_id) DO UPDATE SET track_uri = excluded.track_uri, track_name = excluded.track_name,
     artist_name = excluded.artist_name, context_uri = excluded.context_uri,
     progress_ms = excluded.progress_ms, seen_at = excluded.seen_at`,
)

/**
 * Keep the last live track: Spotify forgets a paused session after a while, and a song paused
 * partway never reaches the play log, so without this the badge would jump back to the song before.
 */
function rememberLive(userId: string, track: SpotifyTrack, value: CurrentlyPlaying, seenAt: number) {
  rememberLiveQuery.run({
    user: userId,
    uri: track.uri,
    name: track.name,
    artist: track.artists[0]?.name ?? 'Unknown',
    context: value.context?.uri ?? null,
    progress: value.progress_ms,
    seen: seenAt,
  })
}

function trackKey(uri: string | null, name: string, artist: string) {
  return uri ?? `${name}|${artist}`
}

function fromSpotify(track: SpotifyTrack): NowPlayingTrack {
  let artist = track.artists[0]?.name ?? 'Unknown'
  return {
    key: trackKey(track.uri, track.name, artist),
    uri: track.uri,
    name: track.name,
    artists: track.artists.map((a) => a.name).join(', ') || artist,
    artist,
    album: track.album?.name ?? null,
    albumUri: track.album?.uri ?? null,
    imageUrl: pickImage(track.album?.images, 600),
    durationMs: track.duration_ms,
    releaseDate: track.album?.release_date ?? null,
  }
}

interface LastPlayRow {
  playedAt: number
  uri: string | null
  name: string
  artist: string
  album: string | null
  albumUri: string | null
  artists: string | null
  imageUrl: string | null
  durationMs: number | null
  releaseDate: string | null
  contextUri: string | null
  contextName: string | null
  /** Where a song cut short was left, when it comes from the last live sighting. */
  progressMs?: number | null
}

/** The newest of the play log and the last track seen live. */
function lastPlay(userId: string, now: number): LastPlayRow | null {
  let logged = loggedPlay(userId, now)
  let live = db
    .query<LastPlayRow, [string, number]>(
      `SELECT l.seen_at AS playedAt, l.track_uri AS uri, l.track_name AS name, l.artist_name AS artist,
              t.album_name AS album, t.album_uri AS albumUri, t.artist_name AS artists,
              t.image_url AS imageUrl, t.duration_ms AS durationMs, t.release_date AS releaseDate,
              l.context_uri AS contextUri, c.name AS contextName, l.progress_ms AS progressMs
       FROM last_live l
         LEFT JOIN tracks t ON t.uri = l.track_uri
         LEFT JOIN contexts c ON c.uri = l.context_uri
       WHERE l.user_id = ? AND l.seen_at <= ?`,
    )
    .get(userId, now)
  // A logged play's time is when it ended, so a song heard through to the end wins over its own
  // live sighting; only something cut short (paused, then abandoned) is newer than the log.
  if (live && (!logged || live.playedAt > logged.playedAt)) return live
  return logged
}

function loggedPlay(userId: string, now: number): LastPlayRow | null {
  return db
    .query<LastPlayRow, [string, number]>(
      `SELECT p.played_at AS playedAt, p.track_uri AS uri, p.track_name AS name, p.artist_name AS artist,
              coalesce(p.album_name, t.album_name) AS album, t.album_uri AS albumUri, t.artist_name AS artists,
              t.image_url AS imageUrl, t.duration_ms AS durationMs, t.release_date AS releaseDate,
              p.context_uri AS contextUri, c.name AS contextName
       FROM plays p
         LEFT JOIN tracks t ON t.uri = p.track_uri
         LEFT JOIN contexts c ON c.uri = p.context_uri
       WHERE p.user_id = ? AND p.played_at <= ? ORDER BY p.played_at DESC LIMIT 1`,
    )
    .get(userId, now)
}

function contextName(uri: string | null | undefined): string | null {
  if (!uri) return null
  return db.query<{ name: string | null }, [string]>('SELECT name FROM contexts WHERE uri = ?').get(uri)?.name ?? null
}

function recentFallback(userId: string, live: LiveStatus, now: number, canControl = false): NowPlaying {
  let row = lastPlay(userId, now)
  if (!row) return { state: 'empty', track: null, progressMs: null, sampledAt: now, playedAt: null, context: null, live, device: null, canControl }
  return {
    state: 'recent',
    track: {
      key: trackKey(row.uri, row.name, row.artist),
      uri: row.uri,
      name: row.name,
      artists: row.artists ?? row.artist,
      artist: row.artist,
      album: row.album,
      albumUri: row.albumUri,
      imageUrl: largeCover(row.imageUrl),
      durationMs: row.durationMs,
      releaseDate: row.releaseDate,
    },
    progressMs: row.progressMs ?? null,
    sampledAt: now,
    playedAt: row.playedAt,
    context: row.contextUri && row.contextName ? { uri: row.contextUri, name: row.contextName } : null,
    live,
    device: null,
    canControl,
  }
}

function toNowPlaying(userId: string, entry: LiveEntry, now: number): NowPlaying {
  let item = entry.value?.item
  if (entry.live !== 'ok' || !entry.value || item?.type !== 'track') return recentFallback(userId, entry.live, now, entry.canControl)
  let contextUri = entry.value.context?.uri
  let name = contextName(contextUri)
  // Progress keeps moving between Spotify polls; report it as of now.
  let elapsed = entry.value.is_playing ? now - entry.fetchedAt : 0
  let progress = entry.value.progress_ms === null ? null : Math.min(entry.value.progress_ms + elapsed, item.duration_ms)
  return {
    state: entry.value.is_playing ? 'playing' : 'paused',
    track: fromSpotify(item),
    progressMs: progress,
    sampledAt: now,
    playedAt: null,
    context: contextUri && name ? { uri: contextUri, name } : null,
    live: 'ok',
    device: 'device' in entry.value && entry.value.device ? { name: entry.value.device.name, type: entry.value.device.type } : null,
    canControl: entry.canControl,
  }
}

/** What to show right now, asking Spotify if the cached answer is stale. */
export async function getNowPlaying(userId: string, client?: SpotifyClient, now = Date.now()): Promise<NowPlaying> {
  let entry = await liveFor(userId, client, now)
  return toNowPlaying(userId, entry, Date.now())
}

/** For the first server render: never waits on Spotify. Uses a recent live answer if there is one. */
export function peekNowPlaying(userId: string, now = Date.now()): NowPlaying {
  let cached = liveCache.get(userId)
  if (cached && now - cached.fetchedAt < 60_000) return toNowPlaying(userId, cached, now)
  return recentFallback(userId, cached?.live ?? 'ok', now, cached?.canControl ?? false)
}

// --- Player commands ---------------------------------------------------------------------------

export type PlayerCommand =
  | { action: 'play'; uri?: string; positionMs?: number }
  | { action: 'pause' }
  | { action: 'next' }
  | { action: 'previous' }
  | { action: 'seek'; positionMs: number }
  | { action: 'queue'; uri: string }

export type CommandResult = { ok: true } | { ok: false; error: string; reconnect?: boolean }

const TRACK_URI = /^spotify:track:[A-Za-z0-9]+$/

/** Parses a command from a form post; null if it isn't a valid one. */
export function parseCommand(form: FormData): PlayerCommand | null {
  let action = String(form.get('action') ?? '')
  let uri = String(form.get('uri') ?? '')
  switch (action) {
    case 'play': {
      if (!uri) return { action }
      if (!TRACK_URI.test(uri)) return null
      let positionMs = Number(form.get('positionMs') ?? 0)
      return Number.isFinite(positionMs) && positionMs > 0 ? { action, uri, positionMs: Math.round(positionMs) } : { action, uri }
    }
    case 'pause':
    case 'next':
    case 'previous':
      return { action }
    case 'seek': {
      let positionMs = Number(form.get('positionMs'))
      return Number.isFinite(positionMs) && positionMs >= 0 ? { action, positionMs } : null
    }
    case 'queue':
      return TRACK_URI.test(uri) ? { action, uri } : null
    default:
      return null
  }
}

/** Runs a player command against the user's active Spotify device. Never throws. */
export async function runCommand(userId: string, command: PlayerCommand, client?: SpotifyClient): Promise<CommandResult> {
  let tokens = await getUserTokens(userId)
  if (!tokens) return { ok: false, error: 'Not connected to Spotify. Log in again.', reconnect: true }
  if (tokens.scope && !tokens.scope.includes(PLAYBACK_CONTROL_SCOPE)) {
    return { ok: false, error: 'Spotify needs your permission to control playback.', reconnect: true }
  }
  client ??= createSpotifyClient(userId)
  try {
    switch (command.action) {
      case 'play':
        await client.play(command.uri ? { uris: [command.uri], positionMs: command.positionMs } : undefined)
        break
      case 'pause':
        await client.pause()
        break
      case 'next':
        await client.next()
        break
      case 'previous':
        await client.previous()
        break
      case 'seek':
        await client.seek(command.positionMs)
        break
      case 'queue':
        await client.addToQueue(command.uri)
        break
    }
  } catch (error) {
    // Whatever happened, the cached state may now be wrong: the next poll should ask Spotify.
    if (command.action !== 'queue') liveCache.delete(userId)
    // Pausing what's already paused (or playing what's playing) is refused with a 403, but the
    // player is already where the user wants it. This happens when the badge's state lags behind.
    if (isAlreadyThere(command, error)) return { ok: true }
    return { ok: false, ...commandError(error) }
  }
  // The next poll should see the change, not a cached answer from before it.
  if (command.action !== 'queue') liveCache.delete(userId)
  return { ok: true }
}

function isAlreadyThere(command: PlayerCommand, error: unknown) {
  let toggle = command.action === 'pause' || (command.action === 'play' && !command.uri)
  return toggle && error instanceof SpotifyApiError && error.status === 403 && !/premium/i.test(error.message)
}

function commandError(error: unknown): { error: string; reconnect?: boolean } {
  if (error instanceof SpotifyAuthError) return { error: error.message, reconnect: true }
  if (error instanceof SpotifyQuotaError) return { error: error.message }
  if (error instanceof SpotifyApiError) {
    if (error.status === 404) return { error: 'No active Spotify device. Start playing on any device first.' }
    if (error.status === 401) return { error: 'Spotify needs your permission to control playback.', reconnect: true }
    if (error.status === 403) {
      return { error: /premium/i.test(error.message) ? 'Player controls need Spotify Premium.' : "Spotify didn't allow that right now." }
    }
  }
  console.warn(`[player] command failed: ${(error as Error).message ?? error}`)
  return { error: "Couldn't reach Spotify. Try again." }
}

/** How soon the browser should ask again. */
export function nextPollMs(nowPlaying: NowPlaying) {
  if (nowPlaying.live === 'reconnect' || nowPlaying.live === 'unavailable') return 60_000
  if (nowPlaying.live === 'paused') return 5 * 60_000
  if (nowPlaying.state === 'playing' && nowPlaying.progressMs !== null && nowPlaying.track?.durationMs) {
    // Catch the change of song promptly.
    let left = nowPlaying.track.durationMs - nowPlaying.progressMs
    if (left > 500 && left < 5_000) return left + 750
  }
  return nowPlaying.state === 'playing' ? 5_000 : 10_000
}

// --- The song's story, from the local play log -------------------------------------------------

export interface TrackStory {
  key: string
  plays: number
  ms: number
  skips: number
  /** Plays whose skip status is known (the export records it; the sync doesn't). */
  skipKnown: number
  days: number
  firstPlayed: number | null
  lastPlayed: number | null
  firstContext: { name: string; uri: string } | null
  /** Lifetime rank among every song you've played, by plays. */
  rank: number | null
  rankOf: number
  months: { key: string; plays: number }[]
  peakMonth: { key: string; plays: number } | null
  bestDay: { day: string; plays: number } | null
  longestStreak: number
  hours: number[]
  weekdays: number[]
  thisYear: number
  last30Days: number
  playedFrom: { name: string; uri: string; plays: number }[]
  playedFromCount: number
  /** Your own playlists that contain it; null when that can't be known (no URI or not indexed yet). */
  inPlaylists: { name: string; uri: string; imageUrl: string | null }[] | null
  playlistIndexing: boolean
  artist: {
    name: string
    imageUrl: string | null
    uri: string | null
    genres: string[]
    plays: number
    tracks: number
    rank: number
    firstPlayed: number
    firstTrack: string
    firstTrackUri: string | null
  } | null
  album: { name: string; plays: number; tracksHeard: number } | null
  /** This song among everything you've played by its artist. */
  artistSongs: ArtistSongs | null
  releaseDate: string | null
}

export interface ArtistSongs {
  /** Distinct songs (by title) you've played by the artist. */
  total: number
  /** This song's place among them by plays; null if you haven't played it yet. */
  rank: number | null
  /** Share of the artist's plays that are this song, 0–1. */
  share: number
  artistPlays: number
  /** Their songs you've played exactly once. */
  playedOnce: number
  /** The top few songs by plays, plus this one if it isn't among them. */
  top: { name: string; uri: string | null; plays: number; current: boolean }[]
  /** One song is 80%+ of your plays of this artist (with at least 5 plays). */
  oneSongArtist: boolean
  /** How many artists in your library are like that. */
  oneSongArtists: number
}

/** One song at least this share of an artist's plays makes a "one-song artist". */
const ONE_SONG_SHARE = 0.8
const ONE_SONG_MIN_PLAYS = 5
const ARTIST_TOP_SONGS = 6

type StoryParams = { user: string; uri: string | null; name: string; artist: string }

// One song can have several URIs (single, album, deluxe) and plays without one (the basic export), so
// match on the URI or on the exact title and artist.
const MATCH = `user_id = $user AND (track_uri = $uri OR (artist_name = $artist AND track_name = $name))`
const MATCH_P = `p.user_id = $user AND (p.track_uri = $uri OR (p.artist_name = $artist AND p.track_name = $name))`

export function getTrackStory(userId: string, track: NowPlayingTrack): TrackStory {
  let story = memo(`track-story:${userId}:${track.key}:${track.artist}:${track.album}`, () => computeStory(userId, track))
  // Not memoized: the index fills in the background and its status changes without a data write.
  let index = playlistIndexStatus(userId)
  let inPlaylists = track.uri && index.indexedAt ? playlistsContaining(userId, track.uri) : null
  return { ...story, inPlaylists, playlistIndexing: index.running, releaseDate: track.releaseDate ?? story.releaseDate }
}

function computeStory(userId: string, track: NowPlayingTrack): Omit<TrackStory, 'inPlaylists' | 'playlistIndexing'> {
  let params: StoryParams = { user: userId, uri: track.uri, name: track.name, artist: track.artist }

  let summary = db
    .query<
      { plays: number; ms: number | null; skips: number; skipKnown: number; days: number; firstPlayed: number | null; lastPlayed: number | null },
      StoryParams
    >(
      `SELECT count(*) FILTER (WHERE ms_played >= ${MIN_STREAM_MS}) AS plays, sum(ms_played) AS ms,
              count(*) FILTER (WHERE skipped = 1) AS skips, count(skipped) AS skipKnown,
              count(DISTINCT local_day) AS days, min(played_at) AS firstPlayed, max(played_at) AS lastPlayed
       FROM plays WHERE ${MATCH}`,
    )
    .get(params)!

  let first = db
    .query<{ uri: string | null; name: string | null }, StoryParams>(
      `SELECT p.context_uri AS uri, c.name FROM plays p LEFT JOIN contexts c ON c.uri = p.context_uri
       WHERE ${MATCH_P} ORDER BY p.played_at LIMIT 1`,
    )
    .get(params)

  let { ranked, total } = trackPlayCounts(userId)
  let rank = summary.plays > 0 ? ranked.filter((plays) => plays > summary.plays).length + 1 : null

  let monthRows = db
    .query<{ key: string; plays: number }, StoryParams>(
      `SELECT substr(local_day, 1, 7) AS key, count(*) FILTER (WHERE ms_played >= ${MIN_STREAM_MS}) AS plays
       FROM plays WHERE ${MATCH} GROUP BY key ORDER BY key`,
    )
    .all(params)
  let months = fillMonths(monthRows, (key) => ({ key, plays: 0 }))
  let peakMonth = monthRows.reduce<{ key: string; plays: number } | null>((best, row) => (row.plays > (best?.plays ?? 0) ? row : best), null)

  let dayRows = db
    .query<{ day: string; plays: number }, StoryParams>(
      `SELECT local_day AS day, count(*) FILTER (WHERE ms_played >= ${MIN_STREAM_MS}) AS plays
       FROM plays WHERE ${MATCH} GROUP BY local_day ORDER BY local_day`,
    )
    .all(params)
  let bestDay = dayRows.reduce<{ day: string; plays: number } | null>((best, row) => (row.plays > (best?.plays ?? 0) ? row : best), null)

  let hours = Array<number>(24).fill(0)
  let weekdays = Array<number>(7).fill(0)
  for (let row of db
    .query<{ hour: number; weekday: number; plays: number }, StoryParams>(
      `SELECT local_hour AS hour, local_weekday AS weekday, count(*) AS plays FROM plays
       WHERE ${MATCH} AND ms_played >= ${MIN_STREAM_MS} GROUP BY hour, weekday`,
    )
    .all(params)) {
    hours[row.hour]! += row.plays
    weekdays[row.weekday]! += row.plays
  }

  let today = Temporal.Now.plainDateISO(userTimeZone(userId))
  let recent = db
    .query<{ thisYear: number; last30: number }, StoryParams & { year: string; since: string }>(
      `SELECT count(*) FILTER (WHERE local_day >= $year) AS thisYear, count(*) FILTER (WHERE local_day >= $since) AS last30
       FROM plays WHERE ${MATCH} AND ms_played >= ${MIN_STREAM_MS} AND local_day >= min($year, $since)`,
    )
    .get({ ...params, year: `${today.year}-01-01`, since: today.subtract({ days: 30 }).toString() })!

  let playedFrom = db
    .query<{ uri: string; name: string | null; plays: number }, StoryParams>(
      `SELECT p.context_uri AS uri, c.name, count(*) AS plays FROM plays p LEFT JOIN contexts c ON c.uri = p.context_uri
       WHERE ${MATCH_P} AND p.context_type = 'playlist'
       GROUP BY p.context_uri ORDER BY plays DESC`,
    )
    .all(params)

  let artist = getArtistProfile(userId, track.artist)
  let artistSongs = getArtistSongs(userId, track)

  let album = track.album
    ? db
        .query<{ plays: number; tracksHeard: number }, { user: string; artist: string; album: string }>(
          `SELECT count(*) FILTER (WHERE ms_played >= ${MIN_STREAM_MS}) AS plays, count(DISTINCT track_name) AS tracksHeard
           FROM plays WHERE user_id = $user AND artist_name = $artist AND album_name = $album`,
        )
        .get({ user: userId, artist: track.artist, album: track.album })
    : null

  let releaseDate = track.uri
    ? (db.query<{ released: string | null }, [string]>('SELECT release_date AS released FROM tracks WHERE uri = ?').get(track.uri)?.released ?? null)
    : null

  return {
    key: track.key,
    plays: summary.plays,
    ms: summary.ms ?? 0,
    skips: summary.skips,
    skipKnown: summary.skipKnown,
    days: summary.days,
    firstPlayed: summary.firstPlayed,
    lastPlayed: summary.lastPlayed,
    firstContext: first?.uri && first.name ? { uri: first.uri, name: first.name } : null,
    rank,
    rankOf: total,
    months,
    peakMonth,
    bestDay,
    longestStreak: longestStreak(dayRows.filter((row) => row.plays > 0).map((row) => row.day)),
    hours,
    weekdays,
    thisYear: recent.thisYear,
    last30Days: recent.last30,
    playedFrom: playedFrom.slice(0, 5).map((row) => ({ uri: row.uri, name: row.name ?? 'Unavailable playlist', plays: row.plays })),
    playedFromCount: playedFrom.length,
    artist: artist
      ? {
          name: artist.name,
          imageUrl: artist.imageUrl,
          uri: artist.uri,
          genres: artist.genres,
          plays: artist.plays,
          tracks: artist.tracks,
          rank: artist.rank,
          firstPlayed: artist.firstPlayed,
          firstTrack: artist.firstTrack,
          firstTrackUri: artist.firstTrackUri,
        }
      : null,
    album: album && album.plays > 0 ? { name: track.album!, ...album } : null,
    artistSongs,
    releaseDate,
  }
}

/** Most consecutive calendar days with at least one play, from sorted YYYY-MM-DD strings. */
export function longestStreak(days: string[]) {
  let best = 0
  let run = 0
  let previous: Temporal.PlainDate | null = null
  for (let day of days) {
    let date = Temporal.PlainDate.from(day)
    run = previous && previous.add({ days: 1 }).equals(date) ? run + 1 : 1
    best = Math.max(best, run)
    previous = date
  }
  return best
}

/**
 * The song against the rest of the artist's songs you've played. Songs are grouped by title (case
 * folded), so a single, its album version and a URI-less export play count as one song.
 */
function getArtistSongs(userId: string, track: NowPlayingTrack): ArtistSongs | null {
  let songs = db
    .query<{ key: string; name: string; uri: string | null; plays: number }, { user: string; artist: string }>(
      `SELECT lower(track_name) AS key, max(track_name) AS name, max(track_uri) AS uri,
              count(*) FILTER (WHERE ms_played >= ${MIN_STREAM_MS}) AS plays
       FROM plays WHERE user_id = $user AND artist_name = $artist
       GROUP BY key HAVING plays > 0 ORDER BY plays DESC, name`,
    )
    .all({ user: userId, artist: track.artist })
  if (!songs.length) return null

  let currentKey = track.name.toLowerCase()
  let index = songs.findIndex((song) => song.key === currentKey)
  let artistPlays = songs.reduce((sum, song) => sum + song.plays, 0)
  let current = index >= 0 ? songs[index]! : null
  let share = current ? current.plays / artistPlays : 0
  let top = songs.slice(0, ARTIST_TOP_SONGS).map((song) => ({ name: song.name, uri: song.uri, plays: song.plays, current: song.key === currentKey }))
  if (current && index >= ARTIST_TOP_SONGS) top.push({ name: current.name, uri: current.uri, plays: current.plays, current: true })

  return {
    total: songs.length,
    rank: index >= 0 ? index + 1 : null,
    share,
    artistPlays,
    playedOnce: songs.filter((song) => song.plays === 1).length,
    top,
    oneSongArtist: artistPlays >= ONE_SONG_MIN_PLAYS && share >= ONE_SONG_SHARE,
    oneSongArtists: oneSongArtistCount(userId),
  }
}

/** Artists where one song is most of what you've played by them. One grouped scan, memoized. */
function oneSongArtistCount(userId: string): number {
  return memo(`one-song-artists:${userId}`, () => {
    let row = db
      .query<{ n: number }, [string, number, number]>(
        `SELECT count(*) AS n FROM (
           SELECT sum(plays) AS total, max(plays) AS top FROM (
             SELECT artist_name, count(*) AS plays FROM plays
             WHERE user_id = ? AND ms_played >= ${MIN_STREAM_MS}
             GROUP BY artist_name, lower(track_name)
           ) GROUP BY artist_name
         ) WHERE total >= ? AND top >= total * ?`,
      )
      .get(userId, ONE_SONG_MIN_PLAYS, ONE_SONG_SHARE)
    return row?.n ?? 0
  })
}

/** Lifetime plays of every song, descending. One scan, shared by every song's story. */
function trackPlayCounts(userId: string) {
  return memo(`track-play-counts:${userId}`, () => {
    let ranked = db
      .query<{ plays: number }, [string]>(
        `SELECT count(*) AS plays FROM plays WHERE user_id = ? AND ms_played >= ${MIN_STREAM_MS}
         GROUP BY coalesce(track_uri, track_name || '|' || artist_name) ORDER BY plays DESC`,
      )
      .all(userId)
      .map((row) => row.plays)
    return { ranked, total: ranked.length }
  })
}

/** Starts the background playlist index when live Spotify access works. */
export function warmPlaylistIndex(userId: string, nowPlaying: NowPlaying) {
  if (nowPlaying.live === 'ok' && nowPlaying.track?.uri) void ensurePlaylistIndex(userId)
}
