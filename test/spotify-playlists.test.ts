import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { db } from '../app/lib/db.ts'
import { insertPlays } from '../app/lib/plays.ts'
import { createSpotifyClient, SpotifyApiError, SpotifyQuotaError, type SpotifyClient } from '../app/lib/spotify/client.ts'
import { getJob, getJobItems, resumeTransfer, startTransfer } from '../app/lib/transfer/jobs.ts'
import { createSpotifySession, RECONNECT_SPOTIFY } from '../app/lib/transfer/spotify.ts'
import type { PortableTrack } from '../app/lib/transfer/sources.ts'
import { DestinationError } from '../app/lib/transfer/types.ts'
import { upsertUser } from '../app/lib/users.ts'
import { spotifyHref } from '../app/ui/format.ts'

const USER = 'creator'
const portable = (overrides: Partial<PortableTrack> = {}): PortableTrack => ({
  name: 'Song',
  artists: ['Band'],
  album: null,
  isrc: null,
  durationMs: null,
  spotifyUri: null,
  ...overrides,
})
const found = (name: string, artist: string) => ({ uri: `spotify:track:${name}`, name, artists: [{ name: artist }] })

let requests: { method: string; path: string; body: any }[] = []

function mockSpotify() {
  spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    let url = new URL(input instanceof Request ? input.url : input.toString())
    requests.push({ method: init?.method ?? 'GET', path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null })
    if (url.pathname === '/v1/me/playlists') return Response.json({ id: 'pl1', external_urls: { spotify: 'https://open.spotify.com/playlist/pl1' } }, { status: 201 })
    if (url.pathname.endsWith('/items')) return Response.json({ snapshot_id: 's' }, { status: 201 })
    if (url.pathname === '/v1/search') return Response.json({ tracks: { items: [found('Old', 'Basic Act')] } })
    return new Response('{}', { status: 404 })
  }) as typeof fetch)
}

async function settle(jobId: number) {
  for (let i = 0; i < 200; i++) {
    let job = getJob(USER, jobId)!
    if (job.status === 'done' || job.status === 'failed') return job
    await Bun.sleep(5)
  }
  throw new Error('job did not settle')
}

beforeEach(async () => {
  requests = []
  for (let table of ['transfer_items', 'transfer_jobs', 'plays', 'tracks', 'users']) db.run(`DELETE FROM ${table}`)
  let now = Date.now()
  await upsertUser({ id: USER, displayName: 'Creator', imageUrl: null }, { accessToken: 'token', scope: ['user-top-read', 'playlist-modify-private'] })
  insertPlays(USER, 'history', [
    ...Array.from({ length: 3 }, (_, i) => ({ playedAt: now - i * 600_000, trackUri: 'spotify:track:hit', trackName: 'Hit', artistName: 'Star', albumName: null, msPlayed: 200_000 })),
    { playedAt: now - 9_000_000, trackUri: null, trackName: 'Old', artistName: 'Basic Act', albumName: null, msPlayed: 200_000 },
  ])
})

afterEach(() => {
  ;(globalThis.fetch as unknown as { mockRestore?(): void }).mockRestore?.()
})

test('links go to the exact item, or search when the URI is missing or not linkable', () => {
  expect(spotifyHref('spotify:track:abc123', 'x')).toBe('https://open.spotify.com/track/abc123')
  expect(spotifyHref('spotify:album:abc123', 'x')).toBe('https://open.spotify.com/album/abc123')
  expect(spotifyHref(null, 'Song & Dance')).toBe('https://open.spotify.com/search/Song%20%26%20Dance')
  expect(spotifyHref('spotify:local:a:b:c:1', 'Local')).toBe('https://open.spotify.com/search/Local')
})

test('a playlist job uses known URIs without lookups and searches only for plays that have none', async () => {
  mockSpotify()
  let job = await settle(startTransfer(USER, { kind: 'top', range: 'all', limit: 10, title: 'My Mix' }, 'spotify'))

  expect(job).toMatchObject({ status: 'done', total: 2, matched: 2, playlistUrl: 'https://open.spotify.com/playlist/pl1' })
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    'GET /v1/search',
    'POST /v1/me/playlists',
    'POST /v1/playlists/pl1/items',
  ])
  expect(requests[1]!.body).toMatchObject({ name: 'My Mix', public: false })
  expect(requests[2]!.body.uris).toEqual(['spotify:track:hit', 'spotify:track:Old'])
  expect(getJobItems(job.id).map((item) => item.spotifyUri)).toEqual(['spotify:track:hit', null])
})

test('an account connected before this feature is asked to reconnect, and nothing is written', async () => {
  mockSpotify()
  await upsertUser({ id: USER, displayName: 'Creator', imageUrl: null }, { accessToken: 'token', scope: ['user-top-read'] })
  let jobId = startTransfer(USER, { kind: 'forgotten', limit: 10 }, 'spotify')
  let job = await settle(jobId)
  expect(job.status).toBe('failed')
  expect(job.error).toContain(RECONNECT_SPOTIFY)
  expect(requests).toEqual([])

  // After reconnecting with the new scope, the same job can finish.
  await upsertUser({ id: USER, displayName: 'Creator', imageUrl: null }, { accessToken: 'token', scope: ['playlist-modify-private'] })
  expect(resumeTransfer(USER, jobId)).toBe(true)
  expect((await settle(jobId)).status).not.toBe('queued')
})

test('search matches must be by the same artist', async () => {
  let session = createSpotifySession({
    searchTracks: async () => [found('Song', 'Cover Band Tribute'), found('Song', 'Someone Else')],
  } as unknown as SpotifyClient)
  expect(await session.match(portable({ artists: ['Original'] }))).toBeNull()
  expect(await session.match(portable({ artists: ['Cover Band'] }))).toMatchObject({ id: 'spotify:track:Song', method: 'search' })
  expect(await session.match(portable({ spotifyUri: 'spotify:track:known' }))).toMatchObject({ id: 'spotify:track:known', method: 'uri' })
})

test('permission and quota failures stop the job instead of failing every track', async () => {
  for (let error of [new SpotifyApiError(403, 'Insufficient client scope'), new SpotifyQuotaError(60)]) {
    let session = createSpotifySession({
      searchTracks: async () => {
        throw error
      },
    } as unknown as SpotifyClient)
    let caught = await session.match(portable()).catch((value) => value)
    expect(caught).toBeInstanceOf(DestinationError)
    expect(caught.fatal).toBe(true)
  }
})

test('adding tracks respects the limit of 100 per request', async () => {
  mockSpotify()
  await createSpotifyClient(USER).addPlaylistItems('pl1', Array.from({ length: 250 }, (_, i) => `spotify:track:t${i}`))
  expect(requests.map((request) => request.body.uris.length)).toEqual([100, 100, 50])
})
