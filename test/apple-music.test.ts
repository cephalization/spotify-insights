import { afterEach, describe, expect, spyOn, test } from 'bun:test'

import {
  createAppleMusicDestination,
  createAppleMusicSession,
  importP8,
  signDeveloperToken,
} from '../app/lib/transfer/apple-music.ts'
import { DestinationError } from '../app/lib/transfer/types.ts'
import type { PortableTrack } from '../app/lib/transfer/sources.ts'

async function generateP8() {
  let pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  let pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
  let pem = `-----BEGIN PRIVATE KEY-----\n${pkcs8.toBase64().match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`
  return { pem, publicKey: pair.publicKey }
}

const decode = (part: string) => JSON.parse(new TextDecoder().decode(Uint8Array.fromBase64(part, { alphabet: 'base64url' })))

const song = (id: string, name: string, artistName: string, durationInMillis: number, isrc?: string) => ({
  id,
  type: 'songs',
  attributes: { name, artistName, durationInMillis, isrc },
})

const track: PortableTrack = {
  name: 'Windowlicker',
  artists: ['Aphex Twin'],
  album: 'Windowlicker',
  isrc: 'GBBPW9900001',
  durationMs: 366_000,
  spotifyUri: 'spotify:track:x',
}

type Call = { url: URL; init?: RequestInit }

function mockApple(handler: (url: URL, init?: RequestInit) => Response) {
  let calls: Call[] = []
  spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    let url = new URL(input instanceof Request ? input.url : input.toString())
    calls.push({ url, init })
    return handler(url, init)
  }) as typeof fetch)
  return calls
}

afterEach(() => {
  ;(globalThis.fetch as unknown as { mockRestore?(): void }).mockRestore?.()
})

describe('developer token', () => {
  test('is an ES256 JWT that verifies against the key pair, with team, key id and origin', async () => {
    let { pem, publicKey } = await generateP8()
    let { token, expiresAt } = await signDeveloperToken(
      { teamId: 'TEAM123', keyId: 'KEY456', origins: ['http://127.0.0.1:44100'] },
      await importP8(pem),
      1_800_000_000,
    )
    let [header, payload, signature] = token.split('.')
    expect(decode(header!)).toEqual({ alg: 'ES256', kid: 'KEY456', typ: 'JWT' })
    expect(decode(payload!)).toEqual({ iss: 'TEAM123', iat: 1_800_000_000, exp: expiresAt, origin: ['http://127.0.0.1:44100'] })
    expect(expiresAt - 1_800_000_000).toBeLessThanOrEqual(15_777_000) // Apple's 6-month maximum

    let valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      Uint8Array.fromBase64(signature!, { alphabet: 'base64url' }),
      new TextEncoder().encode(`${header}.${payload}`),
    )
    expect(valid).toBe(true)
  })

  test('accepts a PEM pasted into .env with literal \\n escapes', async () => {
    let { pem } = await generateP8()
    await expect(importP8(pem.replaceAll('\n', '\\n'))).resolves.toBeDefined()
  })
})

describe('Apple Music session', () => {
  test('matches by ISRC, preferring the catalog entry with the closest duration', async () => {
    let calls = mockApple(() =>
      Response.json({
        data: [
          song('compilation', 'Windowlicker', 'Aphex Twin', 240_000),
          song('single', 'Windowlicker', 'Aphex Twin', 366_500),
        ],
      }),
    )
    let session = createAppleMusicSession('dev', 'user', 'gb')
    expect(await session.match(track)).toEqual({ id: 'single', title: 'Windowlicker — Aphex Twin', method: 'isrc' })
    expect(calls[0]!.url.pathname).toBe('/v1/catalog/gb/songs')
    expect(calls[0]!.url.searchParams.get('filter[isrc]')).toBe('GBBPW9900001')
    let headers = new Headers(calls[0]!.init?.headers)
    expect(headers.get('Authorization')).toBe('Bearer dev')
    expect(headers.get('Music-User-Token')).toBe('user')
  })

  test('falls back to search but rejects results by other artists', async () => {
    let searchResults = [song('cover', 'Windowlicker', 'Some Cover Band', 366_000)]
    mockApple((url) =>
      url.pathname.endsWith('/search')
        ? Response.json({ results: { songs: { data: searchResults } } })
        : Response.json({ data: [] }),
    )
    let session = createAppleMusicSession('dev', 'user', 'us')
    expect(await session.match(track)).toBeNull()

    searchResults.push(song('real', 'Windowlicker (Remastered)', 'Aphex Twin', 367_000))
    expect(await session.match({ ...track, isrc: null })).toMatchObject({ id: 'real', method: 'search' })
  })

  test('creates a library playlist and adds tracks in batches', async () => {
    let calls = mockApple((url) =>
      url.pathname === '/v1/me/library/playlists'
        ? Response.json({ data: [{ id: 'p.abc' }] }, { status: 201 })
        : new Response(null, { status: 204 }),
    )
    let session = createAppleMusicSession('dev', 'user', 'us')
    let playlist = await session.createPlaylist('Road Trip', 'from Spotify')
    expect(playlist).toEqual({ id: 'p.abc', url: 'https://music.apple.com/library/playlist/p.abc' })
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ attributes: { name: 'Road Trip', description: 'from Spotify' } })

    await session.addTracks('p.abc', Array.from({ length: 120 }, (_, index) => `song${index}`))
    let adds = calls.slice(1)
    expect(adds).toHaveLength(3)
    expect(adds[0]!.url.pathname).toBe('/v1/me/library/playlists/p.abc/tracks')
    expect(JSON.parse(String(adds[2]!.init?.body)).data).toHaveLength(20)
  })

  test('an expired Music User Token stops the transfer instead of failing every track', async () => {
    mockApple(() => new Response('Unauthorized', { status: 401 }))
    let session = createAppleMusicSession('dev', 'user', 'us')
    let error = await session.match(track).catch((caught) => caught)
    expect(error).toBeInstanceOf(DestinationError)
    expect(error.fatal).toBe(true)
  })
})

describe('Apple Music destination', () => {
  test('verifies a user token by reading the account storefront', async () => {
    let { pem } = await generateP8()
    let calls = mockApple(() => Response.json({ data: [{ id: 'gb', attributes: { name: 'United Kingdom' } }] }))
    let destination = createAppleMusicDestination({ teamId: 'T', keyId: 'K', privateKey: async () => pem })
    if (destination.connect.kind !== 'musickit') throw new Error('expected MusicKit connect')

    let account = await destination.connect.verifyUserToken('music-user-token')
    expect(account).toEqual({ accountName: 'Apple Music · United Kingdom', meta: { storefront: 'gb' } })
    expect(calls[0]!.url.pathname).toBe('/v1/me/storefront')

    // The developer token is cached between calls.
    expect(await destination.connect.developerToken()).toBe(await destination.connect.developerToken())
  })
})
