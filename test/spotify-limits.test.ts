import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { fetchCover, fillArtwork, getArtworkStatus, smallCover } from '../app/lib/artwork.ts'
import { db } from '../app/lib/db.ts'
import { insertPlays } from '../app/lib/plays.ts'
import { createSpotifyClient, SpotifyQuotaError } from '../app/lib/spotify/client.ts'
import { activePause, bucketFor, listPauses, nextFallbackReset } from '../app/lib/spotify/limits.ts'
import { upsertUser } from '../app/lib/users.ts'

const USER = 'limited'
let calls: string[] = []

beforeEach(async () => {
  for (let table of ['app_state', 'plays', 'tracks', 'users']) db.run(`DELETE FROM ${table}`)
  await upsertUser({ id: USER, displayName: 'L', imageUrl: null }, { accessToken: 'token', expiresAt: new Date(Date.now() + 3_600_000) } as any)
  calls = []
})

afterEach(() => {
  ;(globalThis.fetch as any).mockRestore?.()
})

function respondWith(handler: (url: URL) => Response) {
  return spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
    let url = new URL(input instanceof Request ? input.url : input.toString())
    calls.push(url.pathname)
    return handler(url)
  }) as typeof fetch)
}

test('endpoint families', () => {
  expect(bucketFor('https://api.spotify.com/v1/tracks/abc')).toBe('tracks')
  expect(bucketFor('https://api.spotify.com/v1/me/player/recently-played?limit=50')).toBe('me/player')
  expect(bucketFor('https://api.spotify.com/v1/search?q=x')).toBe('search')
})

test('a quota 429 pauses that endpoint until Retry-After, without touching others', async () => {
  respondWith((url) =>
    url.pathname.startsWith('/v1/tracks/')
      ? Response.json({ error: { status: 429, message: 'API rate limit exceeded' }, reason: 'QUOTA_EXCEEDED' }, { status: 429, headers: { 'Retry-After': '7200' } })
      : Response.json({ items: [], cursors: null }),
  )
  let client = createSpotifyClient(USER)

  let error = await client.track('abc').catch((e) => e)
  expect(error).toBeInstanceOf(SpotifyQuotaError)
  expect(error.message).toContain('paused until')
  let pause = activePause('tracks')!
  expect(pause.until - Date.now()).toBeGreaterThan(7_100_000)

  // Further lookups are refused locally: no request reaches Spotify.
  await expect(client.track('def')).rejects.toBeInstanceOf(SpotifyQuotaError)
  await expect(createSpotifyClient(USER).track('ghi')).rejects.toBeInstanceOf(SpotifyQuotaError)
  expect(calls.filter((path) => path.startsWith('/v1/tracks/'))).toEqual(['/v1/tracks/abc'])

  // Recently-played is a different family and keeps working.
  await client.recentlyPlayed()
  expect(calls.at(-1)).toBe('/v1/me/player/recently-played')
  expect(listPauses().map((p) => p.bucket)).toEqual(['tracks'])
})

test('a quota 429 without Retry-After waits for the next daily reset', async () => {
  respondWith(() => Response.json({ error: { status: 429, message: 'Quota exceeded' } }, { status: 429 }))
  await createSpotifyClient(USER).track('abc').catch(() => {})
  expect(activePause('tracks')!.until).toBe(nextFallbackReset())
  expect(nextFallbackReset(Date.UTC(2026, 10, 11, 0, 30))).toBe(Date.UTC(2026, 10, 11, 1))
  expect(nextFallbackReset(Date.UTC(2026, 10, 11, 2))).toBe(Date.UTC(2026, 10, 12, 1))
})

test('a short 429 is retried with the original request body', async () => {
  let bodies: unknown[] = []
  let first = true
  spyOn(globalThis, 'fetch').mockImplementation((async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)))
    if (first) {
      first = false
      return Response.json({ error: { status: 429, message: 'slow down' } }, { status: 429, headers: { 'Retry-After': '1' } })
    }
    return Response.json({ id: 'pl' }, { status: 201 })
  }) as typeof fetch)
  await createSpotifyClient(USER).createPlaylist('Mix', 'desc')
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).toEqual(bodies[0])
})

test('artwork comes from oEmbed, most-played first, and misses are not retried', async () => {
  let now = Date.now()
  insertPlays(
    USER,
    'history',
    [
      ['spotify:track:aaa', 'Often', 5],
      ['spotify:track:bbb', 'Gone', 2],
      ['spotify:track:ccc', 'Once', 1],
    ].flatMap(([uri, name, count]) =>
      Array.from({ length: count as number }, (_, i) => ({
        playedAt: now - (name as string).length * 1e7 - i * 1e6,
        trackUri: uri as string,
        trackName: name as string,
        artistName: 'Band',
        albumName: 'LP',
        msPlayed: 200_000,
      })),
    ),
  )
  let fake = (async (input: RequestInfo | URL) => {
    let target = new URL(input.toString()).searchParams.get('url')!
    calls.push(target)
    if (target.endsWith('/bbb')) return new Response('not found', { status: 404 })
    return Response.json({ thumbnail_url: `https://image-cdn-fa.spotifycdn.com/image/ab67616d00001e02${'0'.repeat(21)}${target.slice(-3)}` })
  }) as typeof fetch

  let status = await fillArtwork({ fetch: fake, paceMs: 0 })
  expect(status).toMatchObject({ running: false, done: 2, missing: 1 })
  expect(calls.map((url) => url.slice(-3))).toEqual(['aaa', 'bbb', 'ccc'])
  let art = db.query<{ uri: string; image_url: string | null }, []>('SELECT uri, image_url FROM tracks ORDER BY uri').all()
  expect(art[0]!.image_url).toBe(`https://i.scdn.co/image/ab67616d00004851${'0'.repeat(21)}aaa`)
  expect(art[1]!.image_url).toBeNull()

  calls = []
  await fillArtwork({ fetch: fake, paceMs: 0 })
  expect(calls).toEqual([])
  expect(getArtworkStatus().running).toBe(false)
})

test('oEmbed rate limiting pauses the artwork job', async () => {
  let limited = (async () => new Response('', { status: 429, headers: { 'Retry-After': '30' } })) as unknown as typeof fetch
  await expect(fetchCover('spotify:track:x', limited)).rejects.toThrow()
  expect(smallCover('https://x/image/notahash')).toBe('https://x/image/notahash')
})
