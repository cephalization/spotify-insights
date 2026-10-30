import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'

import { db } from '../app/lib/db.ts'
import { syncUser } from '../app/lib/sync.ts'
import { router } from '../app/router.ts'
import { routes } from '../app/routes.ts'

// Drives the real router end to end: Spotify OAuth (with Spotify's endpoints faked), the dashboard,
// history upload, sync, and file export.

const ORIGIN = 'http://127.0.0.1:44100'
const realFetch = globalThis.fetch

function track(id: string, name: string, artist: string, isrc: string) {
  return {
    type: 'track',
    id,
    uri: `spotify:track:${id}`,
    name,
    duration_ms: 200_000,
    artists: [{ id: `artist-${artist}`, name: artist, uri: `spotify:artist:${artist}` }],
    album: { id: `album-${id}`, name: `${name} (Single)`, uri: `spotify:album:${id}`, images: [{ url: `https://img/${id}`, width: 64, height: 64 }] },
    external_ids: { isrc },
  }
}

const now = Date.now()
const spotifyResponses: Record<string, unknown> = {
  '/v1/me': { id: 'listener', display_name: 'Listener', images: [] },
  '/v1/me/player/recently-played': {
    items: [
      { track: track('t1', 'Song One', 'Band', 'USAAA0000001'), played_at: new Date(now - 60_000).toISOString(), context: { type: 'playlist', uri: 'spotify:playlist:p1' } },
      { track: track('t2', 'Song Two', 'Band', 'USAAA0000002'), played_at: new Date(now - 400_000).toISOString(), context: null },
    ],
    next: null,
    limit: 50,
  },
  '/v1/playlists/p1': { id: 'p1', uri: 'spotify:playlist:p1', name: 'Road Trip', images: [], owner: { id: 'listener', display_name: 'Listener' } },
  '/v1/me/tracks': { items: [{ added_at: '2026-01-01T00:00:00Z', track: track('t1', 'Song One', 'Band', 'USAAA0000001') }], next: null, limit: 50 },
  '/v1/me/playlists': {
    items: [
      { id: 'p1', uri: 'spotify:playlist:p1', name: 'Road Trip', collaborative: false, owner: { id: 'listener' }, items: { total: 1 } },
      { id: 'p2', uri: 'spotify:playlist:p2', name: 'Someone Else’s Mix', collaborative: false, owner: { id: 'other' }, items: { total: 30 } },
    ],
    next: null,
    limit: 50,
  },
}

let cookie = ''

function request(path: string, init: RequestInit = {}) {
  let headers = new Headers(init.headers)
  if (cookie) headers.set('Cookie', cookie)
  // Browsers send this on same-origin form posts; cop() relies on it.
  if (init.method === 'POST') headers.set('Sec-Fetch-Site', 'same-origin')
  return router.fetch(new Request(new URL(path, ORIGIN), { ...init, headers, redirect: 'manual' }))
}

function keepCookie(response: Response) {
  let setCookie = response.headers.get('Set-Cookie')
  if (setCookie) cookie = setCookie.split(';')[0]!
}

beforeAll(() => {
  db.run('DELETE FROM users')
  spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    let url = new URL(input instanceof Request ? input.url : input.toString())
    if (url.host === 'accounts.spotify.com') {
      return Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600, token_type: 'Bearer' })
    }
    if (url.host === 'api.spotify.com') {
      let body = spotifyResponses[url.pathname]
      return body ? Response.json(body) : new Response('{}', { status: 404 })
    }
    return realFetch(input, init)
  }) as typeof fetch)
})

afterAll(() => {
  ;(globalThis.fetch as unknown as { mockRestore(): void }).mockRestore()
})

describe('app', () => {
  test('anonymous visitors see the landing page and protected pages redirect', async () => {
    let home = await request('/')
    expect(home.status).toBe(200)
    expect(await home.text()).toContain('Connect Spotify')

    let dashboard = await request('/dashboard')
    expect(dashboard.status).toBe(302)
    expect(dashboard.headers.get('Location')).toBe('/?returnTo=%2Fdashboard')
  })

  test('Spotify OAuth login with PKCE creates a session', async () => {
    let start = await request(routes.auth.login.href())
    expect(start.status).toBe(302)
    keepCookie(start)
    let authorize = new URL(start.headers.get('Location')!)
    expect(authorize.host).toBe('accounts.spotify.com')
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authorize.searchParams.get('scope')).toContain('user-read-recently-played')

    let callback = await request(
      `${routes.auth.callback.href()}?code=abc&state=${authorize.searchParams.get('state')}`,
    )
    expect(callback.status).toBe(302)
    expect(callback.headers.get('Location')).toBe('/dashboard')
    keepCookie(callback)

    let stored = db.query<{ tokens: string }, []>('SELECT tokens FROM users').get()!
    expect(stored.tokens).not.toContain('access') // encrypted at rest
  })

  test('sync stores plays with playlist context and resolves playlist names', async () => {
    let result = await syncUser('listener')
    expect(result.error).toBeUndefined()
    expect(result.newPlays).toBeGreaterThanOrEqual(0)
    let plays = db.query<{ n: number }, []>("SELECT count(*) AS n FROM plays WHERE source = 'sync'").get()!
    expect(plays.n).toBe(2)
  })

  test('dashboard renders top lists, playlists and charts', async () => {
    let response = await request('/dashboard?range=4w')
    expect(response.status).toBe(200)
    let html = await response.text()
    expect(html).toContain('Song One')
    expect(html).toContain('Road Trip')
    expect(html).toContain('When you listen')
    // The range picker is a hydrated client entry.
    expect(html).toContain('range-picker.tsx')
  })

  test('rewind, rediscover and artist pages render from the play log', async () => {
    let rewind = await request('/rewind')
    expect(rewind.status).toBe(302)
    let year = await request(rewind.headers.get('Location')!)
    expect(year.status).toBe(200)
    expect(await year.text()).toContain('minutes of music')

    expect((await request('/rediscover')).status).toBe(200)

    let artist = await request(routes.explore.artist.href({ name: 'Band' }))
    expect(artist.status).toBe(200)
    expect(await artist.text()).toContain('all-time')
    expect((await request(routes.explore.artist.href({ name: 'AC/DC & Friends' }))).status).toBe(404)
  })

  test('uploading a history file imports plays', async () => {
    let body = new FormData()
    body.append(
      'files',
      new File(
        [
          JSON.stringify([
            {
              ts: '2025-03-01T10:00:00Z',
              ms_played: 200_000,
              master_metadata_track_name: 'Old Favourite',
              master_metadata_album_artist_name: 'Classic Act',
              master_metadata_album_album_name: 'Greatest',
              spotify_track_uri: 'spotify:track:old',
            },
          ]),
        ],
        'Streaming_History_Audio_2025.json',
        { type: 'application/json' },
      ),
    )
    let response = await request(routes.data.upload.href(), { method: 'POST', body })
    expect(response.status).toBe(303)
    keepCookie(response)

    let page = await request(routes.data.index.href())
    keepCookie(page)
    expect(await page.text()).toContain('Imported 1 new plays')
  })

  test('cross-site POSTs are rejected', async () => {
    let response = await router.fetch(
      new Request(new URL(routes.data.sync.href(), ORIGIN), {
        method: 'POST',
        headers: { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' },
      }),
    )
    expect(response.status).toBe(403)
  })

  test('transfer page lists only readable playlists and downloads CSV with ISRCs', async () => {
    let page = await (await request(routes.transfer.index.href())).text()
    expect(page).toContain('Road Trip')
    expect(page).toContain('1 followed playlists can')

    let csv = await request(`${routes.transfer.download.href()}?source=${encodeURIComponent('kind=liked')}&format=csv`)
    expect(csv.headers.get('Content-Disposition')).toContain('liked-songs.csv')
    let text = await csv.text()
    expect(text).toContain('Song One,Band,Song One (Single),USAAA0000001')
  })
})
