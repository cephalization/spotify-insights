import { beforeEach, expect, test } from 'bun:test'

import { largeCover } from '../app/lib/artwork.ts'
import { db } from '../app/lib/db.ts'
import { getNowPlaying, getTrackStory, longestStreak, nextPollMs, parseCommand, peekNowPlaying, resetNowPlayingCache, runCommand } from '../app/lib/now-playing.ts'
import { ensurePlaylistIndex, playlistsContaining } from '../app/lib/playlist-index.ts'
import { insertPlays } from '../app/lib/plays.ts'
import { createSpotifyClient, SpotifyApiError, type SpotifyClient } from '../app/lib/spotify/client.ts'
import { bucketFor } from '../app/lib/spotify/limits.ts'
import { NOW_PLAYING_SCOPE, PLAYBACK_CONTROL_SCOPE, PLAYBACK_STATE_SCOPE, SPOTIFY_SCOPES } from '../app/lib/spotify/provider.ts'
import type { CurrentlyPlaying, SpotifyPlaylist, SpotifyTrack } from '../app/lib/spotify/types.ts'
import { saveUserTokens } from '../app/lib/users.ts'

const USER = 'listener-np'
const DAY = 86_400_000

function track(id: string, name: string, artist = 'Star'): SpotifyTrack {
  return {
    type: 'track',
    id,
    uri: `spotify:track:${id}`,
    name,
    duration_ms: 200_000,
    artists: [{ id: 'star', name: artist, uri: 'spotify:artist:star' }, { id: 'guest', name: 'Guest', uri: 'spotify:artist:guest' }],
    album: { id: 'big', name: 'Big', uri: 'spotify:album:big', images: [{ url: 'https://img/640', width: 640, height: 640 }], release_date: '2019-05-03' },
  }
}

function playing(item: SpotifyTrack, progress = 60_000, isPlaying = true): CurrentlyPlaying {
  return { timestamp: Date.now(), progress_ms: progress, is_playing: isPlaying, currently_playing_type: 'track', item, context: null }
}

function fakeClient(answer: () => CurrentlyPlaying | null | Promise<CurrentlyPlaying | null>) {
  let calls = { now: 0, state: 0, commands: [] as string[] }
  let client = {
    async currentlyPlaying() {
      calls.now++
      return answer()
    },
    async playbackState() {
      calls.state++
      let value = await answer()
      return value && { ...value, device: { id: 'd1', name: 'Studio Mac', type: 'Computer', volume_percent: 50, is_active: true }, shuffle_state: false, repeat_state: 'off' }
    },
    async play(options?: { uris?: string[]; positionMs?: number }) {
      calls.commands.push(`play${options?.uris ? `:${options.uris[0]}` : ''}${options?.positionMs ? `@${options.positionMs}` : ''}`)
    },
    async pause() {
      calls.commands.push('pause')
    },
    async next() {
      calls.commands.push('next')
    },
    async previous() {
      calls.commands.push('previous')
    },
    async seek(positionMs: number) {
      calls.commands.push(`seek:${positionMs}`)
    },
    async addToQueue(uri: string) {
      calls.commands.push(`queue:${uri}`)
    },
  } as unknown as SpotifyClient
  return { client, calls }
}

beforeEach(async () => {
  resetNowPlayingCache()
  for (let table of ['plays', 'tracks', 'artists', 'contexts', 'users']) db.run(`DELETE FROM ${table}`)
  db.query("DELETE FROM app_state WHERE key LIKE 'playlist_index:%'").run()
  db.query("INSERT INTO users (id, time_zone) VALUES (?, 'UTC')").run(USER)
  await saveUserTokens(USER, { accessToken: 'access', refreshToken: 'refresh', expiresAt: new Date(Date.now() + 3_600_000), scope: SPOTIFY_SCOPES })

  let now = Date.now()
  insertPlays(USER, 'sync', [
    // Three days in a row, two plays on the middle one, first heard from a playlist.
    { playedAt: now - 12 * DAY, trackUri: 'spotify:track:hit', trackName: 'Hit', artistName: 'Star', albumName: 'Big', msPlayed: 200_000, contextType: 'playlist', contextUri: 'spotify:playlist:road' },
    { playedAt: now - 11 * DAY, trackUri: 'spotify:track:hit', trackName: 'Hit', artistName: 'Star', albumName: 'Big', msPlayed: 200_000 },
    { playedAt: now - 11 * DAY + 600_000, trackUri: 'spotify:track:hit', trackName: 'Hit', artistName: 'Star', albumName: 'Big', msPlayed: 200_000 },
    { playedAt: now - 10 * DAY, trackUri: 'spotify:track:hit', trackName: 'Hit', artistName: 'Star', albumName: 'Big', msPlayed: 200_000 },
    // A short listen doesn't count as a play.
    { playedAt: now - 9 * DAY, trackUri: 'spotify:track:hit', trackName: 'Hit', artistName: 'Star', albumName: 'Big', msPlayed: 5_000 },
    { playedAt: now - 20 * DAY, trackUri: 'spotify:track:other', trackName: 'Other', artistName: 'Star', albumName: 'Big', msPlayed: 200_000 },
    { playedAt: now - 30 * 60_000, trackUri: 'spotify:track:last', trackName: 'Last One', artistName: 'Someone', albumName: null, msPlayed: 200_000 },
  ])
  // The same song from the basic export: no URI, matched by title and artist.
  insertPlays(USER, 'history', [{ playedAt: now - 400 * DAY, trackUri: null, trackName: 'Hit', artistName: 'Star', albumName: 'Big', msPlayed: 200_000 }])
  db.query("INSERT INTO contexts (uri, type, name, fetched_at) VALUES ('spotify:playlist:road', 'playlist', 'Road Trip', 0)").run()
})

test('a live track comes back as playing, with its metadata stored for later', async () => {
  let { client } = fakeClient(() => playing(track('hit', 'Hit')))
  let nowPlaying = await getNowPlaying(USER, client)
  expect(nowPlaying).toMatchObject({ state: 'playing', live: 'ok', track: { key: 'spotify:track:hit', artist: 'Star', artists: 'Star, Guest', imageUrl: 'https://img/640', releaseDate: '2019-05-03' } })
  expect(nowPlaying.progressMs).toBeGreaterThanOrEqual(60_000)
  let stored = db.query<{ released: string }, []>("SELECT release_date AS released FROM tracks WHERE uri = 'spotify:track:hit'").get()
  expect(stored?.released).toBe('2019-05-03')
})

test('Spotify is asked at most once per few seconds per user, however many requests come in', async () => {
  let { client, calls } = fakeClient(() => playing(track('hit', 'Hit')))
  await Promise.all([getNowPlaying(USER, client), getNowPlaying(USER, client), getNowPlaying(USER, client)])
  await getNowPlaying(USER, client)
  expect(calls.state).toBe(1)
  // A page render never waits on Spotify but reuses the fresh answer.
  expect(peekNowPlaying(USER).state).toBe('playing')
})

test('with the playback-state scope the poll reads the full state, including the device', async () => {
  let { client, calls } = fakeClient(() => playing(track('hit', 'Hit')))
  let nowPlaying = await getNowPlaying(USER, client)
  expect(calls).toMatchObject({ state: 1, now: 0 })
  expect(nowPlaying).toMatchObject({ device: { name: 'Studio Mac', type: 'Computer' }, canControl: true })
})

test('tokens from before player controls still get live data, without controls', async () => {
  await saveUserTokens(USER, { accessToken: 'access', scope: SPOTIFY_SCOPES.filter((scope) => scope !== PLAYBACK_STATE_SCOPE && scope !== PLAYBACK_CONTROL_SCOPE) })
  let { client, calls } = fakeClient(() => playing(track('hit', 'Hit')))
  let nowPlaying = await getNowPlaying(USER, client)
  expect(calls).toMatchObject({ state: 0, now: 1 })
  expect(nowPlaying).toMatchObject({ state: 'playing', device: null, canControl: false })

  let result = await runCommand(USER, { action: 'pause' }, client)
  expect(result).toMatchObject({ ok: false, reconnect: true })
  expect(calls.commands).toEqual([])
})

test('player commands reach Spotify and the next poll asks again instead of using the cache', async () => {
  let { client, calls } = fakeClient(() => playing(track('hit', 'Hit')))
  await getNowPlaying(USER, client)
  for (let command of [{ action: 'pause' }, { action: 'play' }, { action: 'next' }, { action: 'previous' }, { action: 'seek', positionMs: 42_000 }, { action: 'play', uri: 'spotify:track:last' }] as const) {
    expect(await runCommand(USER, command, client)).toEqual({ ok: true })
  }
  expect(calls.commands).toEqual(['pause', 'play', 'next', 'previous', 'seek:42000', 'play:spotify:track:last'])
  await getNowPlaying(USER, client)
  expect(calls.state).toBe(2)

  // Queueing doesn't change what's playing, so it keeps the cached answer.
  expect(await runCommand(USER, { action: 'queue', uri: 'spotify:track:other' }, client)).toEqual({ ok: true })
  await getNowPlaying(USER, client)
  expect(calls.state).toBe(2)
})

test("Spotify's player errors become readable messages", async () => {
  let failing = (error: Error) => ({ pause: async () => Promise.reject(error) }) as unknown as SpotifyClient
  expect(await runCommand(USER, { action: 'pause' }, failing(new SpotifyApiError(404, 'NO_ACTIVE_DEVICE')))).toMatchObject({ ok: false, error: expect.stringContaining('No active Spotify device') })
  expect(await runCommand(USER, { action: 'pause' }, failing(new SpotifyApiError(403, 'PREMIUM_REQUIRED')))).toMatchObject({ ok: false, error: expect.stringContaining('Premium') })
  expect(await runCommand(USER, { action: 'pause' }, failing(new SpotifyApiError(401, 'Permissions missing')))).toMatchObject({ ok: false, reconnect: true })
})

test("player commands succeed when Spotify answers with a plain-text id instead of JSON", async () => {
  let requests: string[] = []
  let fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(`${init?.method} ${new URL(String(input)).pathname}`)
    // What Spotify actually sends back for play/pause.
    return new Response('TwGNHNIzncs8a', { status: 200, headers: { 'content-type': 'text/plain' } })
  }) as typeof fetch
  let client = createSpotifyClient(USER, fetchImpl)
  expect(await runCommand(USER, { action: 'pause' }, client)).toEqual({ ok: true })
  expect(await runCommand(USER, { action: 'play' }, client)).toEqual({ ok: true })
  expect(requests).toEqual(['PUT /v1/me/player/pause', 'PUT /v1/me/player/play'])
})

test("pausing what's already paused counts as done, and a failed command never leaves a stale cache", async () => {
  let { client, calls } = fakeClient(() => playing(track('hit', 'Hit')))
  await getNowPlaying(USER, client)
  let restricted = Object.assign(Object.create(client), {
    pause: async () => Promise.reject(new SpotifyApiError(403, 'Player command failed: Restriction violated')),
    next: async () => Promise.reject(new SpotifyApiError(500, 'oops')),
  }) as SpotifyClient
  expect(await runCommand(USER, { action: 'pause' }, restricted)).toEqual({ ok: true })
  await getNowPlaying(USER, client)
  expect(calls.state).toBe(2)

  expect(await runCommand(USER, { action: 'next' }, restricted)).toMatchObject({ ok: false })
  await getNowPlaying(USER, client)
  expect(calls.state).toBe(3)
})

test('commands from forms are validated', () => {
  let form = (fields: Record<string, string>) => {
    let data = new FormData()
    for (let [key, value] of Object.entries(fields)) data.set(key, value)
    return data
  }
  expect(parseCommand(form({ action: 'queue', uri: 'spotify:track:abc123' }))).toEqual({ action: 'queue', uri: 'spotify:track:abc123' })
  expect(parseCommand(form({ action: 'queue', uri: 'spotify:playlist:abc' }))).toBeNull()
  expect(parseCommand(form({ action: 'queue' }))).toBeNull()
  expect(parseCommand(form({ action: 'seek', positionMs: '-5' }))).toBeNull()
  expect(parseCommand(form({ action: 'seek', positionMs: '1500' }))).toEqual({ action: 'seek', positionMs: 1500 })
  expect(parseCommand(form({ action: 'play' }))).toEqual({ action: 'play' })
  expect(parseCommand(form({ action: 'play', uri: 'spotify:track:abc123', positionMs: '61000.4' }))).toEqual({ action: 'play', uri: 'spotify:track:abc123', positionMs: 61000 })
  expect(parseCommand(form({ action: 'play', uri: 'spotify:track:abc123', positionMs: 'soon' }))).toEqual({ action: 'play', uri: 'spotify:track:abc123' })
  expect(parseCommand(form({ action: 'volume' }))).toBeNull()
})

test('with nothing playing, the badge shows the last play from the log', async () => {
  let { client } = fakeClient(() => null)
  let nowPlaying = await getNowPlaying(USER, client)
  expect(nowPlaying).toMatchObject({ state: 'recent', live: 'ok', track: { name: 'Last One', artist: 'Someone' } })
  expect(nowPlaying.playedAt).toBeGreaterThan(Date.now() - DAY)
  expect(nextPollMs(nowPlaying)).toBe(10_000)
})

test('a song paused and abandoned stays on the badge after Spotify forgets the session', async () => {
  // Paused partway: Spotify still reports it, but it never reaches the play log.
  let answer: CurrentlyPlaying | null = playing(track('cut', 'Cut Short'), 95_000, false)
  let { client, calls } = fakeClient(() => answer)
  expect(await getNowPlaying(USER, client)).toMatchObject({ state: 'paused', track: { name: 'Cut Short' } })

  // Later the idle session is gone and Spotify reports nothing.
  answer = null
  resetNowPlayingCache()
  let nowPlaying = await getNowPlaying(USER, client)
  expect(nowPlaying).toMatchObject({ state: 'recent', progressMs: 95_000, track: { name: 'Cut Short', artist: 'Star', imageUrl: 'https://img/640' } })
  expect(peekNowPlaying(USER, Date.now() + 120_000).track?.name).toBe('Cut Short')

  // Pressing play picks it up where it was left.
  await runCommand(USER, { action: 'play', uri: 'spotify:track:cut', positionMs: 95_000 }, client)
  expect(calls.commands).toEqual(['play:spotify:track:cut@95000'])

  // A play logged after it (heard elsewhere while the app was closed) wins again.
  insertPlays(USER, 'sync', [{ playedAt: Date.now() + 1000, trackUri: 'spotify:track:newer', trackName: 'Newer', artistName: 'Someone', albumName: null, msPlayed: 200_000 }])
  expect(peekNowPlaying(USER, Date.now() + 120_000).track?.name).toBe('Newer')
})

test('accounts without the now-playing scope fall back without calling Spotify', async () => {
  await saveUserTokens(USER, { accessToken: 'access', scope: SPOTIFY_SCOPES.filter((scope) => scope !== NOW_PLAYING_SCOPE) })
  let { client, calls } = fakeClient(() => playing(track('hit', 'Hit')))
  let nowPlaying = await getNowPlaying(USER, client)
  expect(calls.now).toBe(0)
  expect(nowPlaying).toMatchObject({ state: 'recent', live: 'reconnect' })
  expect(nextPollMs(nowPlaying)).toBe(60_000)
})

test('a 401 from Spotify asks for a reconnect instead of failing', async () => {
  let { client } = fakeClient(() => {
    throw new SpotifyApiError(401, 'Permissions missing')
  })
  expect(await getNowPlaying(USER, client)).toMatchObject({ state: 'recent', live: 'reconnect' })
})

test("a song's story counts plays across URIs and the export, from the local log", async () => {
  let { client } = fakeClient(() => playing(track('hit', 'Hit')))
  let nowPlaying = await getNowPlaying(USER, client)
  let story = getTrackStory(USER, nowPlaying.track!)

  expect(story.plays).toBe(5) // 4 synced + 1 from the export; the 5-second listen doesn't count
  expect(story.firstPlayed).toBeLessThan(Date.now() - 399 * DAY)
  expect(story.rank).toBe(1)
  expect(story.rankOf).toBe(4)
  expect(story.bestDay?.plays).toBe(2)
  expect(story.longestStreak).toBe(3)
  expect(story.last30Days).toBe(4)
  expect(story.playedFrom).toEqual([{ uri: 'spotify:playlist:road', name: 'Road Trip', plays: 1 }])
  expect(story.releaseDate).toBe('2019-05-03')
  expect(story.artist).toMatchObject({ name: 'Star', firstTrack: 'Hit', rank: 1 })
  expect(story.album).toMatchObject({ name: 'Big', tracksHeard: 2 })
  expect(story.hours.reduce((a, b) => a + b)).toBe(5)
  // Not indexed yet.
  expect(story.inPlaylists).toBeNull()
})

test("a song is compared with the artist's other songs, grouping its versions by title", async () => {
  let { client } = fakeClient(() => playing(track('hit', 'Hit')))
  let songs = getTrackStory(USER, (await getNowPlaying(USER, client)).track!).artistSongs!
  expect(songs).toMatchObject({ total: 2, rank: 1, artistPlays: 6, playedOnce: 1, oneSongArtist: true, oneSongArtists: 1 })
  expect(songs.share).toBeCloseTo(5 / 6)
  expect(songs.top.map((song) => [song.name, song.plays, song.current])).toEqual([['Hit', 5, true], ['Other', 1, false]])

  // The lesser song: ranked second, not a one-song artist from its point of view.
  let other = getTrackStory(USER, { key: 'spotify:track:other', uri: 'spotify:track:other', name: 'Other', artists: 'Star', artist: 'Star', album: null, albumUri: null, imageUrl: null, durationMs: 1, releaseDate: null }).artistSongs!
  expect(other).toMatchObject({ rank: 2, oneSongArtist: false })
})

test('a song you have never played has an empty story', async () => {
  let story = getTrackStory(USER, { key: 'spotify:track:new', uri: 'spotify:track:new', name: 'Brand New', artists: 'Nobody', artist: 'Nobody', album: null, albumUri: null, imageUrl: null, durationMs: 1, releaseDate: null })
  expect(story).toMatchObject({ plays: 0, rank: null, firstPlayed: null, artist: null })
})

test('the playlist index reads only your own playlists and skips unchanged ones', async () => {
  let reads: string[] = []
  let snapshots: Record<string, string> = { mine: 's1', collab: 'c1' }
  let playlist = (id: string, owner: string, collaborative = false): SpotifyPlaylist => ({
    id, uri: `spotify:playlist:${id}`, name: id.toUpperCase(), collaborative, owner: { id: owner }, images: [], snapshot_id: snapshots[id],
  })
  let client = {
    me: async () => ({ id: USER, display_name: null }),
    myPlaylists: async () => [playlist('mine', USER), playlist('collab', 'friend', true), playlist('followed', 'friend')],
    async playlistTracks(id: string) {
      reads.push(id)
      return id === 'mine' ? [track('hit', 'Hit'), track('other', 'Other')] : [track('hit', 'Hit')]
    },
  } as unknown as SpotifyClient

  let status = await ensurePlaylistIndex(USER, client)
  expect(status.indexedAt).toBeNumber()
  expect(reads).toEqual(['mine', 'collab'])
  // Their songs land in the catalog even if never played, credits and all (the artist web uses them).
  expect(db.query<{ artist: string }, []>("SELECT artist_name AS artist FROM tracks WHERE uri = 'spotify:track:other'").get()?.artist).toBe('Star, Guest')
  expect(playlistsContaining(USER, 'spotify:track:hit').map((p) => p.name)).toEqual(['COLLAB', 'MINE'])
  expect(getTrackStory(USER, { key: 'spotify:track:hit', uri: 'spotify:track:hit', name: 'Hit', artists: 'Star', artist: 'Star', album: 'Big', albumUri: null, imageUrl: null, durationMs: 1, releaseDate: null }).inPlaylists).toHaveLength(2)

  // Within a day nothing is refreshed.
  reads.length = 0
  await ensurePlaylistIndex(USER, client)
  expect(reads).toEqual([])

  // A day later only the changed playlist is re-read.
  snapshots.mine = 's2'
  await ensurePlaylistIndex(USER, client, Date.now() + 25 * 3_600_000)
  expect(reads).toEqual(['mine'])
})

test('the now-playing poll is rate-limited separately from the recently-played sync', () => {
  expect(bucketFor('https://api.spotify.com/v1/me/player/currently-playing?additional_types=track')).toBe('me/player/currently-playing')
  expect(bucketFor('https://api.spotify.com/v1/me/player/recently-played')).toBe('me/player')
  expect(bucketFor('https://api.spotify.com/v1/me/player?additional_types=track')).toBe('me/player/currently-playing')
  expect(bucketFor('https://api.spotify.com/v1/me/player/queue?uri=x')).toBe('me/player/control')
  expect(bucketFor('https://api.spotify.com/v1/me/player/pause')).toBe('me/player/control')
})

test('helpers', () => {
  expect(longestStreak(['2026-01-01', '2026-01-02', '2026-01-04', '2026-01-05', '2026-01-06'])).toBe(3)
  expect(longestStreak([])).toBe(0)
  let hash = 'ab67616d00004851' + 'a'.repeat(24)
  expect(largeCover(`https://i.scdn.co/image/${hash}`)).toBe(`https://i.scdn.co/image/ab67616d0000b273${'a'.repeat(24)}`)
  expect(largeCover('data:image/svg+xml,x')).toBe('data:image/svg+xml,x')
})
