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

await import('../server.ts')
