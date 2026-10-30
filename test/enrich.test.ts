import { beforeEach, expect, test } from 'bun:test'

import { db } from '../app/lib/db.ts'
import { enrichLibrary, getMetadataCoverage } from '../app/lib/enrich.ts'
import { insertPlays } from '../app/lib/plays.ts'
import { resolveRange } from '../app/lib/range.ts'
import { SpotifyApiError, SpotifyQuotaError, type SpotifyClient } from '../app/lib/spotify/client.ts'
import { getTopArtists, getTopTracks } from '../app/lib/stats.ts'

const USER = 'enricher'

beforeEach(() => {
  for (let table of ['plays', 'tracks', 'artists', 'users']) db.run(`DELETE FROM ${table}`)
  db.query('INSERT INTO users (id) VALUES (?)').run(USER)
  let now = Date.now()
  insertPlays(USER, 'history', [
    ...Array.from({ length: 5 }, (_, i) => ({ playedAt: now - i * 600_000, trackUri: 'spotify:track:hit', trackName: 'Hit', artistName: 'Star', albumName: 'Big', msPlayed: 200_000 })),
    { playedAt: now - 9_000_000, trackUri: 'spotify:track:deep', trackName: 'Deep Cut', artistName: 'Star', albumName: 'Big', msPlayed: 200_000 },
    { playedAt: now - 9_600_000, trackUri: 'spotify:track:gone', trackName: 'Removed', artistName: 'Ghost', albumName: null, msPlayed: 200_000 },
  ])
})

function fakeClient(overrides: Partial<SpotifyClient> = {}) {
  let calls: string[] = []
  let client = {
    async track(id: string) {
      calls.push(`track:${id}`)
      if (id === 'gone') throw new SpotifyApiError(404, 'not found')
      return {
        type: 'track', id, uri: `spotify:track:${id}`, name: id, duration_ms: 1, external_ids: { isrc: `ISRC-${id}` },
        artists: [{ id: 'star', name: 'Star', uri: 'spotify:artist:star' }],
        album: { id: 'big', name: 'Big', uri: 'spotify:album:big', images: [{ url: `https://img/${id}`, width: 64, height: 64 }] },
      }
    },
    async artist(id: string) {
      calls.push(`artist:${id}`)
      return { id, uri: `spotify:artist:${id}`, name: 'Star', images: [{ url: 'https://img/star-photo', width: 320, height: 320 }] }
    },
    ...overrides,
  } as unknown as SpotifyClient
  return { client, calls }
}

test('enriches most-played tracks first, then their artists, and caches tracks Spotify no longer has', async () => {
  let { client, calls } = fakeClient()
  let status = await enrichLibrary(USER, { tracks: 10, artists: 10 }, client)

  expect(calls).toEqual(['track:hit', 'track:deep', 'track:gone', 'artist:star'])
  expect(status).toMatchObject({ running: false, tracks: { done: 3, total: 3 }, artists: { done: 1, total: 1 } })
  expect(getMetadataCoverage(USER)).toMatchObject({ tracks: 3, withMetadata: 3, withImages: 1 })

  let range = resolveRange(new URLSearchParams('range=4w'), { first: null, last: null })
  expect(getTopTracks(USER, range)[0]!.imageUrl).toBe('https://img/hit')
  // Top artists prefer the artist photo over album art, and the cache picked up the new data.
  expect(getTopArtists(USER, range)[0]!.imageUrl).toBe('https://img/star-photo')

  // Nothing left to do on a second run.
  calls.length = 0
  await enrichLibrary(USER, { tracks: 10, artists: 10 }, client)
  expect(calls).toEqual([])
})

test('respects the budget and stops cleanly on quota errors', async () => {
  let { client } = fakeClient({
    async track() {
      throw new SpotifyQuotaError(3600)
    },
  })
  let status = await enrichLibrary(USER, { tracks: 1, artists: 0 }, client)
  expect(status.tracks.total).toBe(1)
  expect(status.error).toContain('quota')
  expect(status.running).toBe(false)
})
