export {}

// Preview the dashboard with generated listening data and no Spotify account:
//   bun run demo
// Uses a separate database (data/demo.sqlite) and signs every request in as a demo user. Pages that call
// the live Spotify API (Spotify's Top, Transfer playlists) will show an error in this mode.

Bun.env.DATABASE_PATH = 'data/demo.sqlite'
// Demo auth is switched on in-process only (see app/env.ts), never via environment variables.
;(globalThis as { __insightsDemoUser?: string }).__insightsDemoUser = 'demo'
Bun.env.SESSION_SECRET ||= 'demo-session-secret-not-for-real-use'
Bun.env.SPOTIFY_CLIENT_ID ||= 'demo'
Bun.env.SPOTIFY_CLIENT_SECRET ||= 'demo'
Bun.env.SYNC_CRON = '0 0 1 1 *'

const { db } = await import('../app/lib/db.ts')
const { insertPlays } = await import('../app/lib/plays.ts')

const existing = db.query<{ n: number }, []>("SELECT count(*) AS n FROM plays WHERE user_id = 'demo'").get()!
if (existing.n === 0) {
  console.log('Seeding demo listening history…')
  db.query("INSERT OR IGNORE INTO users (id, display_name, last_synced_at) VALUES ('demo', 'Demo Listener', ?)").run(Date.now())

  // Deterministic PRNG so the demo looks the same every time.
  let seed = 42
  const random = () => ((seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32) / 2 ** 32)
  const pick = <T,>(items: T[], weights: number[]) => {
    let total = weights.reduce((a, b) => a + b, 0)
    let roll = random() * total
    for (let [index, weight] of weights.entries()) if ((roll -= weight) < 0) return items[index]!
    return items.at(-1)!
  }

  const artists = [
    ['Aurora Lanes', ['Night Drive', 'Glass Coast']],
    ['The Quiet Machines', ['Low Orbit', 'Static Bloom']],
    ['Mira Sol', ['Paper Suns']],
    ['Hollow Pines', ['Woodsmoke', 'Lantern Season']],
    ['DJ Cartograph', ['Map of the Night']],
    ['Velvet Arcade', ['Coin Slot Hearts']],
    ['Juniper & the Tides', ['Saltwater Letters']],
    ['Neon Fathom', ['Deep End']],
    ['Kasimir Vale', ['Concrete Lullabies']],
    ['Ostara', ['Spring Theory', 'Equinox']],
    ['Bright Static', ['Signal/Noise']],
    ['Lumen Choir', ['Cathedral Tapes']],
  ] as const

  const songWords = ['Fever', 'Satellite', 'Golden', 'Undertow', 'Mirrors', 'Afterglow', 'Northbound', 'Halflight', 'Echoes', 'Paper Planes', 'Riverbed', 'Overpass', 'Comet', 'Slow Motion', 'Daydream', 'Wildfire']
  const days = 1095
  // When each artist enters (and, for one, leaves) your rotation, so Rewind has real discoveries and
  // Rediscover has a forgotten favorite. Fractions of the 3-year window.
  const debut = [0, 0, 0, 0, 0, 0, 0.1, 0.42, 0, 0.55, 0.75, 0.8]
  const farewell = [1, 1, 1, 1, 1, 1, 1, 1, 0.78, 1, 1, 1]

  // Generated cover art (SVG data URIs) so the demo isn't a wall of placeholders.
  const hues = [150, 290, 25, 200, 330, 95, 260, 180, 45, 310, 5, 230]
  const cover = (hue: number, variant: number, round = false) =>
    `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 55%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360} 60% 22%)"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/>${
        round
          ? `<circle cx="50" cy="40" r="18" fill="hsl(${hue} 30% 92% / .85)"/><path d="M18 100c4-26 18-38 32-38s28 12 32 38z" fill="hsl(${hue} 30% 92% / .85)"/>`
          : `<circle cx="${30 + variant * 15}" cy="${65 - variant * 10}" r="${18 + variant * 6}" fill="hsl(${(hue + 180) % 360} 80% 70% / .35)"/><path d="M0 ${70 + variant * 4}Q50 ${40 + variant * 9} 100 ${72 - variant * 3}V100H0z" fill="hsl(${hue} 40% 12% / .55)"/>`
      }</svg>`,
    )}`

  const catalog = artists.flatMap(([artist, albums], artistIndex) =>
    albums.flatMap((album, albumIndex) =>
      Array.from({ length: 6 }, (_, trackIndex) => ({
        artistIndex,
        image: cover(hues[artistIndex]!, albumIndex),
        uri: `spotify:track:demo${artistIndex}${albumIndex}${trackIndex}`,
        name: `${songWords[(artistIndex * 3 + albumIndex * 5 + trackIndex) % songWords.length]}${trackIndex > 3 ? ' (Reprise)' : ''}`,
        artist,
        album,
        weight: (1 / (artistIndex + 1.5)) * (1 / (trackIndex + 1)) * (albumIndex === 0 ? 1.4 : 1),
      })),
    ),
  )
  const playlists = [
    ['spotify:playlist:demo-focus', 'Deep Focus Mix'],
    ['spotify:playlist:demo-run', 'Morning Run'],
    ['spotify:playlist:demo-chill', 'Sunday Slowdown'],
  ] as const
  for (let [uri, name] of playlists) {
    db.query("INSERT OR IGNORE INTO contexts (uri, type, name, owner_name, fetched_at) VALUES (?, 'playlist', ?, 'Demo Listener', ?)").run(uri, name, Date.now())
  }

  const hourWeights = [1, 0.5, 0.2, 0.1, 0.1, 0.2, 0.8, 2, 3, 3.5, 3, 2.5, 2.5, 3, 3.5, 3, 2.5, 3, 3.5, 4, 4, 3.5, 2.5, 1.5]
  for (let track of catalog) {
    db.query(
      `INSERT OR IGNORE INTO tracks (uri, name, artist_name, artist_uri, album_name, image_url, enriched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(track.uri, track.name, track.artist, `spotify:artist:demo${track.artistIndex}`, track.album, track.image, Date.now())
  }
  for (let [index, [name]] of artists.entries()) {
    db.query('INSERT OR IGNORE INTO artists (uri, name, image_url, genres, fetched_at) VALUES (?, ?, ?, ?, ?)').run(
      `spotify:artist:demo${index}`,
      name,
      cover(hues[index]!, 0, true),
      JSON.stringify([['dream pop', 'indie'], ['ambient', 'electronica'], ['art pop'], ['folk', 'indie folk']][index % 4]),
      Date.now(),
    )
  }

  const plays = []
  const today = Temporal.Now.plainDateISO()

  for (let dayOffset = days; dayOffset >= 0; dayOffset--) {
    let date = today.subtract({ days: dayOffset })
    let weekend = date.dayOfWeek >= 6
    let season = 1 + 0.35 * Math.sin((date.dayOfYear / 365) * Math.PI * 2)
    let count = Math.round((weekend ? 28 : 18) * season * (0.4 + random() * 1.2))
    if (random() < 0.06) continue // the odd day off

    for (let index = 0; index < count; index++) {
      let hour = pick([...Array(24).keys()], hourWeights)
      let at = date.toPlainDateTime({ hour, minute: Math.floor(random() * 60), second: Math.floor(random() * 60) })
      // Taste drifts: newer artists get more plays recently.
      let drift = 1 - dayOffset / days
      let track = pick(
        catalog,
        catalog.map((t, i) =>
          drift < debut[t.artistIndex]! || drift > farewell[t.artistIndex]! ? 0 : t.weight * (1 + (i / catalog.length) * drift * 2),
        ),
      )
      let skipped = random() < 0.12
      let synced = dayOffset < 120
      let playlist = synced && random() < 0.6 ? pick([...playlists], [5, 3, 2]) : null
      plays.push({
        source: synced ? 'sync' : 'history',
        play: {
          playedAt: at.toZonedDateTime(Temporal.Now.timeZoneId()).epochMilliseconds,
          trackUri: track.uri,
          trackName: track.name,
          artistName: track.artist,
          albumName: track.album,
          msPlayed: skipped ? Math.floor(random() * 25_000) : 150_000 + Math.floor(random() * 120_000),
          skipped: synced ? null : skipped,
          contextType: playlist ? 'playlist' : synced ? 'album' : null,
          contextUri: playlist?.[0] ?? null,
        },
      })
    }
  }

  insertPlays('demo', 'history', plays.filter((p) => p.source === 'history').map((p) => p.play))
  insertPlays('demo', 'sync', plays.filter((p) => p.source === 'sync').map((p) => p.play))
  console.log(`Seeded ${plays.length.toLocaleString()} plays.`)
}

// Scenes for the artist web: groups of artists you listen to in the same sessions and keep on the same
// playlists, with a few artists who bridge two scenes. Seeded once, separately, so older demo
// databases get them too.
const scenesSeeded = db.query<{ value: string }, []>("SELECT value FROM app_state WHERE key = 'demo:scenes'").get()
if (!scenesSeeded) {
  console.log('Seeding demo scenes for the artist web…')
  let seed = 7
  const random = () => ((seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32) / 2 ** 32)
  const pickOne = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)]!
  const scenes = [
    { name: 'Late Night Jazz', hue: 40, artists: ['Blue Hour Trio', 'Ada Lindqvist', 'The Smoke Room', 'Cassius Reed', 'Velour Quartet', 'Nina Okafor', 'Midnight Standard', 'Teo Marchetti'] },
    { name: 'Hard Edges', hue: 0, artists: ['Iron Choir', 'Rust Belt Saints', 'Black Meridian', 'Sever', 'Thunder Ledger', 'Glass Jaw', 'Ashfall', 'Kilowatt'] },
    { name: 'Bedroom Pop', hue: 320, artists: ['soft serve', 'Lola Haze', 'paper moons', 'Fern & Fable', 'June Kitamura', 'cassette girl', 'Daisy Arcade', 'mellowfuzz'] },
    { name: 'Warehouse', hue: 190, artists: ['KLOKWERK', 'Subsonic Tide', 'Ravel Unit', 'Ostinato', 'Pulse Theory', 'Grid Ghost', 'Low End Society', 'Ninefold'] },
    { name: 'Front Porch', hue: 90, artists: ['Willow Creek Band', 'Hattie Monroe', 'The Gravel Road', 'Elias Fenn', 'Copperhead Kin', 'Prairie Lights', 'Sadie Bell', 'Old Mill Ramblers'] },
  ]
  // Artists who belong to two scenes.
  const bridges: [number, number, string][] = [
    [0, 4, 'Jesse Calloway'],
    [2, 3, 'Neon Lullaby'],
    [1, 3, 'Concrete Psalm'],
  ]
  const members = scenes.map((scene) => [...scene.artists])
  for (let [a, b, name] of bridges) members[a]!.push(name), members[b]!.push(name)
  const all = [...new Set(members.flat())]
  const sceneOf = new Map(all.map((name) => [name, members.findIndex((list) => list.includes(name))]))
  const trackOf = (artist: string, n: number) => `spotify:track:scene${all.indexOf(artist)}x${n}`
  for (let artist of all) {
    let index = all.indexOf(artist)
    let hue = scenes[sceneOf.get(artist)!]!.hue + (index % 5) * 9
    for (let n = 0; n < 4; n++) {
      db.query('INSERT OR IGNORE INTO tracks (uri, name, artist_name, artist_uri, album_name, image_url, enriched_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        trackOf(artist, n),
        ['Opening', 'Second Wind', 'Hold Still', 'Last Call'][n]!,
        artist,
        `spotify:artist:scene${index}`,
        `${artist} LP`,
        `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="hsl(${hue} 55% 45%)"/></svg>`)}`,
        Date.now(),
      )
    }
  }

  // Playlists made by others, played from in recent (synced) sessions.
  const sources = scenes.map((scene, i) => [`spotify:playlist:demo-src${i}`, `${scene.name} Essentials`] as const)
  for (let [uri, name] of sources) {
    db.query("INSERT OR IGNORE INTO contexts (uri, type, name, owner_name, fetched_at) VALUES (?, 'playlist', ?, 'Spotify', ?)").run(uri, name, Date.now())
  }

  // Each scene has a favourite few: weight artists so plays aren't uniform.
  const weightOf = (artist: string) => 1 / (1 + (all.indexOf(artist) % 8) * 0.45)
  const plays = []
  const now = Date.now()
  for (let session = 0; session < 1400; session++) {
    let start = now - Math.floor(random() * 1095) * 86_400_000 - Math.floor(random() * 86_400_000)
    let scene = Math.floor(random() * random() * scenes.length * 1.2) % scenes.length
    let synced = now - start < 120 * 86_400_000
    let source = synced && random() < 0.5 ? sources[scene]! : null
    let at = start
    let length = 4 + Math.floor(random() * 10)
    for (let n = 0; n < length; n++) {
      let pool = random() < 0.88 ? members[scene]! : pickOne(members)
      let total = pool.reduce((sum, artist) => sum + weightOf(artist), 0)
      let roll = random() * total
      let artist = pool.find((name) => (roll -= weightOf(name)) < 0) ?? pool[0]!
      let ms = 150_000 + Math.floor(random() * 90_000)
      at += ms + Math.floor(random() * 20_000)
      plays.push({
        source: synced ? 'sync' : 'history',
        play: {
          playedAt: at,
          trackUri: trackOf(artist, Math.floor(random() * random() * 4)),
          trackName: 'Opening',
          artistName: artist,
          albumName: `${artist} LP`,
          msPlayed: ms,
          contextType: source ? 'playlist' : synced ? 'album' : null,
          contextUri: source?.[0] ?? null,
        },
      })
    }
  }
  for (let play of plays) {
    play.play.trackName = ['Opening', 'Second Wind', 'Hold Still', 'Last Call'][Number(play.play.trackUri.split('x').at(-1))]!
  }
  insertPlays('demo', 'history', plays.filter((p) => p.source === 'history').map((p) => p.play))
  insertPlays('demo', 'sync', plays.filter((p) => p.source === 'sync').map((p) => p.play))

  // Your own playlists: one per scene, plus a mixed one, already indexed.
  const ownPlaylists = [
    ...scenes.map((scene, i) => ({ uri: `spotify:playlist:demo-own${i}`, name: `my ${scene.name.toLowerCase()}`, artists: members[i]!.slice(0, 6) })),
    { uri: 'spotify:playlist:demo-own-mix', name: 'road trip 2024', artists: [members[0]![0]!, members[4]![1]!, members[4]![2]!, members[2]![0]!] },
  ]
  for (let playlist of ownPlaylists) {
    db.query('INSERT OR IGNORE INTO user_playlists (user_id, uri, name, snapshot_id, indexed_at) VALUES (?, ?, ?, ?, ?)').run('demo', playlist.uri, playlist.name, 'demo', Date.now())
    for (let artist of playlist.artists) {
      for (let n = 0; n < 2; n++) {
        db.query('INSERT OR IGNORE INTO playlist_tracks (user_id, playlist_uri, track_uri) VALUES (?, ?, ?)').run('demo', playlist.uri, trackOf(artist, n))
      }
    }
  }
  db.query("INSERT INTO app_state (key, value) VALUES ('playlist_index:demo', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(Date.now() + 10 * 365 * 86_400_000))
  db.query("INSERT INTO app_state (key, value) VALUES ('demo:scenes', '1')").run()
  console.log(`Seeded ${plays.length.toLocaleString()} scene plays.`)
}

// Collaborations (songs crediting two artists) and a day you found three new artists at once.
if (!db.query<{ value: string }, []>("SELECT value FROM app_state WHERE key = 'demo:web2'").get()) {
  let seed = 11
  const random = () => ((seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32) / 2 ** 32)
  const collabs: [string, string, string][] = [
    ['Blue Hour Trio', 'Nina Okafor', 'Smoke Signals'],
    ['Blue Hour Trio', 'Hattie Monroe', 'Porch Light Blues'],
    ['KLOKWERK', 'Neon Lullaby', 'Pillow Bass'],
    ['Iron Choir', 'Concrete Psalm', 'Hymn for the Machine'],
    ['Lola Haze', 'paper moons', 'Two Moons'],
    ['Aurora Lanes', 'Mira Sol', 'Paper Coast'],
  ]
  const found = ['Marisol Vega', 'The Night Ferry', 'Oda Haugen']
  const now = Date.now()
  const plays = []
  for (let [index, [a, b, title]] of collabs.entries()) {
    let uri = `spotify:track:collab${index}`
    db.query('INSERT OR IGNORE INTO tracks (uri, name, artist_name, album_name, enriched_at) VALUES (?, ?, ?, ?, ?)').run(uri, title, `${a}, ${b}`, title, now)
    for (let k = 0; k < 25; k++) {
      plays.push({ playedAt: now - Math.floor(random() * 900) * 86_400_000 - Math.floor(random() * 80_000_000), trackUri: uri, trackName: title, artistName: a, albumName: title, msPlayed: 200_000 })
    }
  }
  // First heard together on one day about 8 months ago, then kept in rotation.
  let day = now - 240 * 86_400_000
  for (let [index, artist] of found.entries()) {
    let uri = `spotify:track:found${index}`
    db.query('INSERT OR IGNORE INTO tracks (uri, name, artist_name, album_name, enriched_at) VALUES (?, ?, ?, ?, ?)').run(uri, 'First Light', artist, 'New Arrivals', now)
    plays.push({ playedAt: day + index * 240_000, trackUri: uri, trackName: 'First Light', artistName: artist, albumName: 'New Arrivals', msPlayed: 200_000 })
    for (let k = 0; k < 160; k++) {
      plays.push({ playedAt: day + Math.floor(random() * 230) * 86_400_000 + 3_600_000 + Math.floor(random() * 80_000_000), trackUri: uri, trackName: 'First Light', artistName: artist, albumName: 'New Arrivals', msPlayed: 200_000 })
    }
  }
  insertPlays('demo', 'history', plays)
  db.query("INSERT INTO app_state (key, value) VALUES ('demo:web2', '1')").run()
}

await import('../server.ts')
