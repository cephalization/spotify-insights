import { memo } from './cache.ts'
import { db } from './db.ts'
import { MIN_STREAM_MS } from './stats.ts'

// The artist web: which of your artists belong together, judged only by your own listening (Spotify no
// longer offers related artists). Three independent layers, each a weighted artist-to-artist graph:
//
//   sessions   - you played one right after the other (within a listening session)
//   playlists  - they share one of your own playlists (a deliberate choice)
//   sources    - you played both from the same playlist, mix or radio someone else made
//
// Raw counts favour whoever you play most, so each layer is normalized like a cosine:
// weight(a,b) / sqrt(strength(a) * strength(b)), which puts every pair on a 0..1 scale and lets a
// small artist's one strong tie show up next to a big artist's many.

export interface WebNode {
  name: string
  plays: number
  ms: number
  tracks: number
  firstPlayed: number
  lastPlayed: number
  imageUrl: string | null
}

export interface WebEdge {
  /** Node indices, a < b. */
  a: number
  b: number
  /** Back-to-back plays: a then b, b then a. */
  sessions?: { ab: number; ba: number; score: number }
  /** Shared playlists of your own: how many, and a few names. */
  playlists?: { count: number; names: string[]; score: number }
  /** Shared sources you played from: how many, and a few names. */
  sources?: { count: number; names: string[]; score: number }
}

export type WebLayer = 'sessions' | 'playlists' | 'sources'

export interface ArtistWeb {
  nodes: WebNode[]
  edges: WebEdge[]
  /** How much each layer had to work with, for the toggles and empty states. */
  totals: { sessions: number; playlists: number; sources: number }
}

export const WEB_SIZES = [50, 150, 300] as const
export const DEFAULT_WEB_SIZE = 150

/** A pause longer than this between two plays starts a new session. */
export const SESSION_GAP_MS = 15 * 60_000
/** Per layer, each artist keeps its strongest few ties (the graph would be a hairball otherwise). */
const KEEP_PER_NODE = 10
/** A source with more artists than this (a giant radio or "Liked Songs"-like mix) says little about any pair. */
const MAX_SOURCE_ARTISTS = 80
/** Playing an artist from a source this many times makes it part of that source. */
const MIN_SOURCE_PLAYS = 2
const NAMES_PER_EDGE = 3

export function getArtistWeb(userId: string, size = DEFAULT_WEB_SIZE): ArtistWeb {
  return memo(`artist-web:${userId}:${size}`, () => buildArtistWeb(userId, size))
}

function buildArtistWeb(userId: string, size: number): ArtistWeb {
  let nodes = topArtists(userId, size)
  let index = new Map(nodes.map((node, i) => [node.name, i]))
  attachImages(nodes, index)

  let sessions = sessionPairs(userId, index)
  let playlists = playlistPairs(userId, index)
  let sources = sourcePairs(userId, index)

  let edges = new Map<string, WebEdge>()
  let edgeFor = (key: string) => {
    let edge = edges.get(key)
    if (!edge) {
      let [a, b] = key.split(':').map(Number) as [number, number]
      edges.set(key, (edge = { a, b }))
    }
    return edge
  }
  for (let [key, score] of strongest(sessions.weights, nodes.length)) {
    let { ab, ba } = sessions.directed.get(key)!
    edgeFor(key).sessions = { ab, ba, score }
  }
  for (let [key, score] of strongest(playlists.weights, nodes.length)) {
    let shared = playlists.shared.get(key)!
    edgeFor(key).playlists = { count: shared.length, names: shared.slice(0, NAMES_PER_EDGE), score }
  }
  for (let [key, score] of strongest(sources.weights, nodes.length)) {
    let shared = sources.shared.get(key)!
    edgeFor(key).sources = { count: shared.length, names: shared.slice(0, NAMES_PER_EDGE), score }
  }

  return {
    nodes,
    edges: [...edges.values()],
    totals: { sessions: sessions.transitions, playlists: playlists.playlists, sources: sources.sources },
  }
}

function topArtists(userId: string, size: number): WebNode[] {
  return db
    .query<WebNode, [string, number]>(
      `SELECT artist_name AS name, count(*) AS plays, sum(ms_played) AS ms,
              count(DISTINCT coalesce(track_uri, track_name)) AS tracks,
              min(played_at) AS firstPlayed, max(played_at) AS lastPlayed, NULL AS imageUrl
       FROM plays WHERE user_id = ? AND ms_played >= ${MIN_STREAM_MS}
       GROUP BY artist_name ORDER BY plays DESC, name LIMIT ?`,
    )
    .all(userId, size)
}

/**
 * The node a track belongs to. The play log files a song under its first artist; the catalog keeps
 * every credited artist joined with ", ", so take the longest leading run that names a node (artist
 * names can contain commas themselves).
 */
function creditedNode(credited: string | null, index: Map<string, number>): number | undefined {
  if (!credited) return undefined
  let exact = index.get(credited)
  if (exact !== undefined) return exact
  let parts = credited.split(', ')
  for (let end = parts.length - 1; end >= 1; end--) {
    let found = index.get(parts.slice(0, end).join(', '))
    if (found !== undefined) return found
  }
  return undefined
}

function attachImages(nodes: WebNode[], index: Map<string, number>) {
  // Artist photos first, then any cover of theirs: both from the local catalog, no requests.
  for (let row of db.query<{ name: string; image: string | null }, []>('SELECT name, image_url AS image FROM artists WHERE image_url IS NOT NULL').all()) {
    let i = index.get(row.name)
    if (i !== undefined) nodes[i]!.imageUrl ??= row.image
  }
  for (let row of db.query<{ credited: string; image: string }, []>('SELECT artist_name AS credited, image_url AS image FROM tracks WHERE image_url IS NOT NULL').all()) {
    let i = creditedNode(row.credited, index)
    if (i !== undefined) nodes[i]!.imageUrl ??= row.image
  }
}

function pairKey(a: number, b: number) {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function add(map: Map<string, number>, key: string, by: number) {
  map.set(key, (map.get(key) ?? 0) + by)
}

/** Back-to-back plays of two different artists within one session. */
function sessionPairs(userId: string, index: Map<string, number>) {
  let weights = new Map<string, number>()
  let directed = new Map<string, { ab: number; ba: number }>()
  let transitions = 0
  let rows = db
    .query<Record<string, never>, [string]>(
      `SELECT played_at, ms_played, artist_name FROM plays
       WHERE user_id = ? AND ms_played >= ${MIN_STREAM_MS} ORDER BY played_at`,
    )
    .values(userId) as [number, number, string][]

  let prevEnd = -Infinity
  let prevArtist: string | null = null
  for (let [playedAt, msPlayed, artist] of rows) {
    // played_at is when playback ended.
    let started = playedAt - msPlayed
    if (prevArtist !== null && prevArtist !== artist && started - prevEnd <= SESSION_GAP_MS) {
      let from = index.get(prevArtist)
      let to = index.get(artist)
      if (from !== undefined && to !== undefined) {
        let key = pairKey(from, to)
        add(weights, key, 1)
        let counts = directed.get(key) ?? { ab: 0, ba: 0 }
        if (from < to) counts.ab++
        else counts.ba++
        directed.set(key, counts)
        transitions++
      }
    }
    prevEnd = playedAt
    prevArtist = artist
  }
  return { weights, directed, transitions }
}

/**
 * Pairs that share a group (a playlist, a source). A pair in a small group is a stronger tie than one
 * in a big group, so each shared group adds 1/(k-1), k being the group's artist count.
 */
function groupPairs(groups: Map<string, { name: string; members: Set<number> }>) {
  let weights = new Map<string, number>()
  let shared = new Map<string, string[]>()
  // Smallest groups first, so the names an edge shows are the most specific ones.
  let ordered = [...groups.values()].filter((group) => group.members.size >= 2).sort((x, y) => x.members.size - y.members.size)
  for (let group of ordered) {
    let members = [...group.members]
    let by = 1 / (members.length - 1)
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        let key = pairKey(members[i]!, members[j]!)
        add(weights, key, by)
        let names = shared.get(key)
        if (names) names.push(group.name)
        else shared.set(key, [group.name])
      }
    }
  }
  return { weights, shared, groups: ordered.length }
}

/** Your own playlists, from the playlist index. */
function playlistPairs(userId: string, index: Map<string, number>) {
  let rows = db
    .query<{ playlist: string; name: string; played: string | null; credited: string | null }, [string]>(
      `SELECT pt.playlist_uri AS playlist, up.name,
              (SELECT p.artist_name FROM plays p WHERE p.user_id = pt.user_id AND p.track_uri = pt.track_uri LIMIT 1) AS played,
              t.artist_name AS credited
       FROM playlist_tracks pt
         JOIN user_playlists up ON up.user_id = pt.user_id AND up.uri = pt.playlist_uri
         LEFT JOIN tracks t ON t.uri = pt.track_uri
       WHERE pt.user_id = ?`,
    )
    .all(userId)
  let groups = new Map<string, { name: string; members: Set<number> }>()
  for (let row of rows) {
    let node = (row.played !== null ? index.get(row.played) : undefined) ?? creditedNode(row.credited, index)
    if (node === undefined) continue
    let group = groups.get(row.playlist)
    if (!group) groups.set(row.playlist, (group = { name: row.name, members: new Set() }))
    group.members.add(node)
  }
  let pairs = groupPairs(groups)
  return { ...pairs, playlists: pairs.groups }
}

/**
 * Playlists, mixes and radio you played from that aren't your own playlists (those are the playlists
 * layer). Albums and artist pages are left out: they hold one artist, or link features only.
 */
function sourcePairs(userId: string, index: Map<string, number>) {
  let rows = db
    .query<{ uri: string; name: string | null; artist: string }, [string, string]>(
      `SELECT p.context_uri AS uri, c.name, p.artist_name AS artist
       FROM plays p LEFT JOIN contexts c ON c.uri = p.context_uri
       WHERE p.user_id = ? AND p.context_uri IS NOT NULL AND p.ms_played >= ${MIN_STREAM_MS}
         AND coalesce(p.context_type, '') NOT IN ('album', 'artist', 'collection')
         AND p.context_uri NOT LIKE 'spotify:album:%' AND p.context_uri NOT LIKE 'spotify:artist:%'
         AND p.context_uri NOT LIKE '%:collection'
         AND p.context_uri NOT IN (SELECT uri FROM user_playlists WHERE user_id = ?)
       GROUP BY p.context_uri, p.artist_name HAVING count(*) >= ${MIN_SOURCE_PLAYS}`,
    )
    .all(userId, userId)
  let groups = new Map<string, { name: string; members: Set<number> }>()
  for (let row of rows) {
    let node = index.get(row.artist)
    if (node === undefined) continue
    let group = groups.get(row.uri)
    if (!group) groups.set(row.uri, (group = { name: row.name ?? sourceLabel(row.uri), members: new Set() }))
    group.members.add(node)
  }
  for (let [uri, group] of groups) if (group.members.size > MAX_SOURCE_ARTISTS) groups.delete(uri)
  let pairs = groupPairs(groups)
  return { ...pairs, sources: pairs.groups }
}

function sourceLabel(uri: string) {
  let kind = uri.split(':')[1] ?? 'source'
  return kind === 'playlist' ? 'a playlist' : kind === 'station' ? 'a radio station' : `a ${kind}`
}

/**
 * Normalizes a layer's raw pair weights and keeps each node's strongest ties. Returns key -> score
 * (0..1) for the pairs that survive.
 */
function strongest(weights: Map<string, number>, nodeCount: number): Map<string, number> {
  let strength = new Float64Array(nodeCount)
  for (let [key, weight] of weights) {
    let [a, b] = key.split(':').map(Number) as [number, number]
    strength[a] = strength[a]! + weight
    strength[b] = strength[b]! + weight
  }
  let scored: [string, number, number, number][] = []
  for (let [key, weight] of weights) {
    let [a, b] = key.split(':').map(Number) as [number, number]
    scored.push([key, weight / Math.sqrt(strength[a]! * strength[b]!), a, b])
  }
  scored.sort((x, y) => y[1] - x[1])
  let kept = new Map<string, number>()
  let count = new Uint16Array(nodeCount)
  for (let [key, score, a, b] of scored) {
    if (count[a]! >= KEEP_PER_NODE && count[b]! >= KEEP_PER_NODE) continue
    count[a] = count[a]! + 1
    count[b] = count[b]! + 1
    kept.set(key, Math.round(score * 1000) / 1000)
  }
  return kept
}
