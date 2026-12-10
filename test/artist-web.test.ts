import { beforeEach, expect, test } from 'bun:test'

import { getArtistWeb, SESSION_GAP_MS, type ArtistWeb } from '../app/lib/artist-web.ts'
import { db } from '../app/lib/db.ts'
import { insertPlays } from '../app/lib/plays.ts'

const USER = 'listener-web'
const MIN = 60_000
const T0 = Date.UTC(2025, 0, 1)

/** A run of plays one after another, each 3 minutes long. */
function session(start: number, artists: string[], context?: string) {
  return artists.map((artist, i) => ({
    playedAt: start + (i + 1) * 3 * MIN,
    trackUri: `spotify:track:${artist.replaceAll(/\W/g, '')}${i % 2}`,
    trackName: `${artist} song ${i % 2}`,
    artistName: artist,
    albumName: null,
    msPlayed: 3 * MIN,
    contextType: context ? 'playlist' : null,
    contextUri: context ?? null,
  }))
}

function edge(web: ArtistWeb, a: string, b: string) {
  let i = web.nodes.findIndex((node) => node.name === a)
  let j = web.nodes.findIndex((node) => node.name === b)
  return web.edges.find((e) => (e.a === i && e.b === j) || (e.a === j && e.b === i))
}

beforeEach(() => {
  for (let table of ['plays', 'tracks', 'contexts', 'users']) db.run(`DELETE FROM ${table}`)
  db.query("INSERT INTO users (id, time_zone) VALUES (?, 'UTC')").run(USER)
})

test('artists played back to back are connected, with the direction counted', () => {
  insertPlays(USER, 'history', [
    ...session(T0, ['Ada', 'Bo', 'Ada', 'Bo', 'Cy']),
    // A long break: the last play before it and the first after aren't a pair.
    ...session(T0 + 15 * MIN + SESSION_GAP_MS + MIN, ['Dee', 'Cy']),
  ])
  let web = getArtistWeb(USER)
  expect(web.nodes.map((node) => node.name).sort()).toEqual(['Ada', 'Bo', 'Cy', 'Dee'])
  let ab = edge(web, 'Ada', 'Bo')!
  let forward = web.nodes[ab.a]!.name === 'Ada' ? ab.sessions!.ab : ab.sessions!.ba
  expect(forward).toBe(2)
  expect(ab.sessions!.ab + ab.sessions!.ba).toBe(3)
  expect(edge(web, 'Bo', 'Cy')?.sessions).toMatchObject({ score: expect.any(Number) })
  expect(edge(web, 'Cy', 'Dee')?.sessions).toBeDefined()
  // Cy ended the first session and Dee started the next: only their pair within session 2 counts.
  expect((edge(web, 'Cy', 'Dee')!.sessions!.ab + edge(web, 'Cy', 'Dee')!.sessions!.ba)).toBe(1)
  expect(edge(web, 'Ada', 'Dee')).toBeUndefined()
  expect(web.totals.sessions).toBe(5)
})

test('skips (short plays) neither link artists nor appear as nodes', () => {
  insertPlays(USER, 'history', [
    ...session(T0, ['Ada', 'Bo']),
    { playedAt: T0 + 7 * MIN, trackUri: null, trackName: 'skipped', artistName: 'Zed', albumName: null, msPlayed: 4_000 },
  ])
  let web = getArtistWeb(USER)
  expect(web.nodes.some((node) => node.name === 'Zed')).toBe(false)
})

test('your playlists connect the artists on them, including songs you never played', () => {
  insertPlays(USER, 'history', session(T0, ['Ada', 'Bo', 'Cy']))
  db.query("INSERT INTO tracks (uri, name, artist_name) VALUES ('spotify:track:never', 'Unplayed', 'Cy, Guest')").run()
  db.query("INSERT INTO user_playlists (user_id, uri, name, indexed_at) VALUES (?, 'spotify:playlist:mine', 'Mine', 1)").run(USER)
  for (let uri of ['spotify:track:Ada0', 'spotify:track:never']) {
    db.query("INSERT INTO playlist_tracks (user_id, playlist_uri, track_uri) VALUES (?, 'spotify:playlist:mine', ?)").run(USER, uri)
  }
  let web = getArtistWeb(USER)
  // Ada and Cy were never played back to back, but share a playlist (Cy via the credited first artist).
  expect(edge(web, 'Ada', 'Cy')?.playlists).toMatchObject({ count: 1, names: ['Mine'] })
  expect(edge(web, 'Ada', 'Cy')?.sessions).toBeUndefined()
  expect(web.totals.playlists).toBe(1)
})

test("sources are other people's playlists you played from; albums and your own playlists don't count", () => {
  db.query("INSERT INTO contexts (uri, type, name, fetched_at) VALUES ('spotify:playlist:radar', 'playlist', 'Radar', 0)").run()
  db.query("INSERT INTO user_playlists (user_id, uri, name, indexed_at) VALUES (?, 'spotify:playlist:mine', 'Mine', 1)").run(USER)
  insertPlays(USER, 'sync', [
    // Ada and Cy each twice from Radar, in separate sessions (so no back-to-back link between them).
    ...session(T0, ['Ada', 'Ada'], 'spotify:playlist:radar'),
    ...session(T0 + 10 * SESSION_GAP_MS, ['Cy', 'Cy'], 'spotify:playlist:radar'),
    // Bo and Dee only share your own playlist as a source: that's the playlists layer's business.
    ...session(T0 + 20 * SESSION_GAP_MS, ['Bo', 'Bo'], 'spotify:playlist:mine'),
    ...session(T0 + 30 * SESSION_GAP_MS, ['Dee', 'Dee'], 'spotify:playlist:mine'),
    // An album groups nothing.
    ...session(T0 + 40 * SESSION_GAP_MS, ['Eve', 'Eve'], 'spotify:album:x').map((play) => ({ ...play, contextType: 'album' })),
    ...session(T0 + 50 * SESSION_GAP_MS, ['Ada', 'Ada'], 'spotify:album:x').map((play) => ({ ...play, contextType: 'album' })),
  ])
  let web = getArtistWeb(USER)
  expect(edge(web, 'Ada', 'Cy')?.sources).toMatchObject({ count: 1, names: ['Radar'] })
  expect(edge(web, 'Bo', 'Dee')?.sources).toBeUndefined()
  expect(edge(web, 'Ada', 'Eve')).toBeUndefined()
  expect(web.totals.sources).toBe(1)
})

test('scores are normalized: a small artist tied only to a big one scores high', () => {
  let plays = []
  // Big plays with many artists; Tiny only ever comes right after Big.
  for (let day = 0; day < 20; day++) plays.push(...session(T0 + day * 86_400_000, ['Big', `Other${day % 10}`, 'Big', 'Tiny']))
  insertPlays(USER, 'history', plays)
  let web = getArtistWeb(USER)
  let tiny = edge(web, 'Big', 'Tiny')!.sessions!.score
  let other = edge(web, 'Big', 'Other0')!.sessions!.score
  expect(tiny).toBeGreaterThan(other)
  expect(tiny).toBeLessThanOrEqual(1)
})

test('the web keeps only the most-played artists', () => {
  insertPlays(USER, 'history', session(T0, ['Ada', 'Ada', 'Ada', 'Bo', 'Bo', 'Cy']))
  expect(getArtistWeb(USER, 2).nodes.map((node) => node.name)).toEqual(['Ada', 'Bo'])
})
