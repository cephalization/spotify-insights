import { memo } from './cache.ts'
import { db } from './db.ts'
import { MIN_STREAM_MS } from './stats.ts'

// The artist web: which of your artists belong together, judged only by your own listening (Spotify no
// longer offers related artists). Three independent layers, each a weighted artist-to-artist graph:
//
//   sessions   - you played one right after the other (within a listening session)
//   playlists  - they share one of your own playlists (a deliberate choice)
//   features   - they're credited on the same song (features and collaborations)
//   sources    - you played both from the same playlist, mix or radio someone else made
//   discovered - you first heard both on the same day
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
  /** Plays per calendar year, from `ArtistWeb.years.first` on (for the replay). */
  years: number[]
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
  /** Songs crediting both: how many, and a few titles. */
  features?: { count: number; names: string[]; score: number }
  /** First heard on the same day (YYYY-MM-DD), with how many others of your artists. */
  discovered?: { day: string; others: number; score: number }
}

export type WebLayer = 'sessions' | 'playlists' | 'features' | 'sources' | 'discovered'

export interface ArtistWeb {
  nodes: WebNode[]
  edges: WebEdge[]
  /** How much each layer had to work with, for the toggles and empty states. */
  totals: Record<WebLayer, number>
  /** The calendar years the history spans. */
  years: { first: number; last: number }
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
/** The start of an imported history makes every artist look newly found; skip it for "found together". */
const DISCOVERY_WARMUP_DAYS = 30

/**
 * Building the web reads the whole play log (a second or two for a long history), and almost any
 * write invalidates the shared memo cache (a new song seen live, an enrichment batch). A web a few
 * minutes old looks the same, so it's kept until data changed AND it's this old.
 */
const WEB_MAX_AGE_MS = 15 * 60_000
const webCache = new Map<string, { at: number; value: ArtistWeb }>()

export function getArtistWeb(userId: string, size = DEFAULT_WEB_SIZE, now = Date.now()): ArtistWeb {
  let key = `artist-web:${userId}:${size}`
  let kept = webCache.get(key)
  if (kept && now - kept.at < WEB_MAX_AGE_MS) return kept.value
  let value = memo(key, () => buildArtistWeb(userId, size))
  if (kept?.value !== value) webCache.set(key, { at: now, value })
  return value
}

/** Builds the default web ahead of time (after a sync), so the page doesn't wait for it. Never throws. */
export function warmArtistWeb(userId: string) {
  setTimeout(() => {
    try {
      webCache.delete(`artist-web:${userId}:${DEFAULT_WEB_SIZE}`)
      getArtistWeb(userId)
    } catch (error) {
      console.warn(`[artist-web] ${userId}: ${(error as Error).message ?? error}`)
    }
  }, 0)
}

/** For tests. */
export function resetArtistWebCache() {
  webCache.clear()
}

function buildArtistWeb(userId: string, size: number): ArtistWeb {
  let log = readLog(userId)
  let perYear = artistYears(log)
  let nodes = topArtists(log, perYear, size)
  let index = new Map(nodes.map((node, i) => [node.name, i]))
  attachImages(nodes, index)
  let { years, firstDays } = attachYears(perYear, nodes, index)

  let sessions = sessionPairs(log, index)
  let playlists = playlistPairs(userId, index)
  let sources = sourcePairs(userId, index)
  let features = featurePairs(userId, index)
  let discovered = discoveryPairs(firstDays, index)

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

  for (let [key, score] of strongest(features.weights, nodes.length)) {
    let shared = features.shared.get(key)!
    edgeFor(key).features = { count: shared.length, names: shared.slice(0, NAMES_PER_EDGE), score }
  }
  for (let [key, score] of strongest(discovered.weights, nodes.length)) {
    let { day, size } = discovered.days.get(key)!
    edgeFor(key).discovered = { day, others: size - 2, score }
  }

  return {
    nodes,
    edges: [...edges.values()],
    totals: {
      sessions: sessions.transitions,
      playlists: playlists.playlists,
      sources: sources.sources,
      features: features.songs,
      discovered: discovered.groups,
    },
    years,
  }
}

interface ArtistYear {
  artist: string
  year: number
  plays: number
  ms: number
  firstPlayed: number
  lastPlayed: number
  firstDay: string
}

/** [played_at, ms_played, artist_name, local_day, song key], oldest first. */
type LogRow = [number, number, string, string, string]

/**
 * The whole play log (counted plays only), read once in time order. Everything that needs every
 * play works from this in memory: grouping in JS beats SQLite's GROUP BY over half a million rows.
 */
function readLog(userId: string): LogRow[] {
  return db
    .query<Record<string, never>, [string]>(
      `SELECT played_at, ms_played, artist_name, local_day, coalesce(track_uri, track_name) FROM plays
       WHERE user_id = ? AND ms_played >= ${MIN_STREAM_MS} ORDER BY played_at`,
    )
    .values(userId) as LogRow[]
}

/** Per artist and year: it serves the ranking, the replay and discovery. */
function artistYears(log: LogRow[]): ArtistYear[] {
  let groups = new Map<string, ArtistYear>()
  for (let [playedAt, ms, artist, day] of log) {
    let year = Number(day.slice(0, 4))
    let key = `${year}\u0000${artist}`
    let group = groups.get(key)
    // The log is in time order, so the first play seen is the earliest.
    if (!group) groups.set(key, { artist, year, plays: 1, ms, firstPlayed: playedAt, lastPlayed: playedAt, firstDay: day })
    else {
      group.plays++
      group.ms += ms
      group.lastPlayed = playedAt
    }
  }
  return [...groups.values()]
}

function topArtists(log: LogRow[], perYear: ArtistYear[], size: number): WebNode[] {
  let all = new Map<string, WebNode>()
  for (let row of perYear) {
    let node = all.get(row.artist)
    if (!node) {
      all.set(row.artist, { name: row.artist, plays: row.plays, ms: row.ms, tracks: 0, firstPlayed: row.firstPlayed, lastPlayed: row.lastPlayed, imageUrl: null, years: [] })
      continue
    }
    node.plays += row.plays
    node.ms += row.ms
    node.firstPlayed = Math.min(node.firstPlayed, row.firstPlayed)
    node.lastPlayed = Math.max(node.lastPlayed, row.lastPlayed)
  }
  let nodes = [...all.values()].sort((p, q) => q.plays - p.plays || (p.name < q.name ? -1 : p.name > q.name ? 1 : 0)).slice(0, size)
  // Distinct songs, for the chosen few only.
  let songs = new Map(nodes.map((node) => [node.name, new Set<string>()]))
  for (let row of log) songs.get(row[2])?.add(row[4])
  for (let node of nodes) node.tracks = songs.get(node.name)!.size
  return nodes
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

/** Every node credited on a song, reading the ", "-joined credits left to right (longest names first). */
function creditedNodes(credited: string, index: Map<string, number>): number[] {
  let parts = credited.split(', ')
  let found: number[] = []
  for (let start = 0; start < parts.length; ) {
    let matched = 0
    for (let end = parts.length; end > start; end--) {
      let node = index.get(parts.slice(start, end).join(', '))
      if (node !== undefined) {
        if (!found.includes(node)) found.push(node)
        matched = end - start
        break
      }
    }
    start += matched || 1
  }
  return found
}

function attachYears(rows: ArtistYear[], nodes: WebNode[], index: Map<string, number>) {
  // Every artist's first day (one scan serves the replay and "found together").
  let firstDays = new Map<string, string>()
  for (let row of rows) {
    let known = firstDays.get(row.artist)
    if (!known || row.firstDay < known) firstDays.set(row.artist, row.firstDay)
  }
  let first = Infinity
  let last = -Infinity
  for (let row of rows) {
    if (!index.has(row.artist)) continue
    first = Math.min(first, row.year)
    last = Math.max(last, row.year)
  }
  if (!Number.isFinite(first)) first = last = new Date().getFullYear()
  for (let node of nodes) node.years = Array.from({ length: last - first + 1 }, () => 0)
  for (let row of rows) {
    let i = index.get(row.artist)
    if (i !== undefined) nodes[i]!.years[row.year - first] = row.plays
  }
  return { years: { first, last }, firstDays }
}

/** Songs that credit two of your artists (only songs you've played or keep in your playlists). */
function featurePairs(userId: string, index: Map<string, number>) {
  let rows = db
    .query<{ name: string; credited: string }, [string, string]>(
      `SELECT t.name, t.artist_name AS credited FROM tracks t
       WHERE t.artist_name LIKE '%, %'
         AND (EXISTS (SELECT 1 FROM plays p WHERE p.user_id = ? AND p.track_uri = t.uri)
           OR EXISTS (SELECT 1 FROM playlist_tracks pt WHERE pt.user_id = ? AND pt.track_uri = t.uri))`,
    )
    .all(userId, userId)
  let weights = new Map<string, number>()
  let shared = new Map<string, string[]>()
  let songs = 0
  for (let row of rows) {
    let credited = creditedNodes(row.credited, index)
    if (credited.length < 2) continue
    songs++
    for (let i = 0; i < credited.length; i++) {
      for (let j = i + 1; j < credited.length; j++) {
        let key = pairKey(credited[i]!, credited[j]!)
        // Versions of one song (remaster, live, radio edit) count once.
        let title = row.name.replace(/\s+[-(\[].*$/, '')
        let titles = shared.get(key) ?? []
        if (titles.some((known) => known.toLowerCase() === title.toLowerCase())) continue
        titles.push(title)
        shared.set(key, titles)
        add(weights, key, 1)
      }
    }
  }
  return { weights, shared, songs }
}

/** Artists first heard on the same day (after the history's first month, when everything is "new"). */
function discoveryPairs(firstDays: Map<string, string>, index: Map<string, number>) {
  let rows = [...firstDays].map(([artist, day]) => ({ artist, day }))
  let start = rows.reduce((min, row) => (row.day < min ? row.day : min), '9999-12-31')
  let warmup = start === '9999-12-31' ? start : Temporal.PlainDate.from(start).add({ days: DISCOVERY_WARMUP_DAYS }).toString()
  let groups = new Map<string, { name: string; members: Set<number> }>()
  for (let row of rows) {
    let node = index.get(row.artist)
    if (node === undefined || row.day < warmup) continue
    let group = groups.get(row.day)
    if (!group) groups.set(row.day, (group = { name: row.day, members: new Set() }))
    group.members.add(node)
  }
  let pairs = groupPairs(groups)
  let days = new Map<string, { day: string; size: number }>()
  for (let [key, names] of pairs.shared) days.set(key, { day: names[0]!, size: groups.get(names[0]!)!.members.size })
  return { weights: pairs.weights, days, groups: pairs.groups }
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
function sessionPairs(rows: LogRow[], index: Map<string, number>) {
  let weights = new Map<string, number>()
  let directed = new Map<string, { ab: number; ba: number }>()
  let transitions = 0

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
