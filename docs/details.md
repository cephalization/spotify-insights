# Spotify Insights: details

Reference material moved out of the README: features, Spotify API constraints, transfers, and stack notes.

## What's in it

- **Insights**: listening time, plays, top tracks, artists, albums and playlists for any date range, ranked by plays or time. Includes a listening-over-time chart and a weekday × hour heatmap.
- **History**: every play you've ever made, newest first, with infinite scroll. Grouped by day with artwork, the playlist it was played from, skips and time played. Jump to any date or year.
- **Rewind**: a year in review for every year in your history. Minutes, song and artist of the year, biggest day, songs on repeat, longest streak, artists you discovered, a month-by-month leader, listening badges, and a one-click "top 100 of the year" playlist.
- **Rediscover**: forgotten favorites (songs you played a lot that have gone quiet for 6+ months), which you can send straight to a playlist, plus *On this day* across past years.
- **Artist web**: your most-played artists (50, 150 or 300) as a map of who belongs together, built only from your own listening since Spotify no longer offers related artists or genres. Five layers you can switch on and off: artists you play back to back in a session, artists who share your own playlists, collaborations (songs crediting both), artists you play from the same playlists and mixes made by others, and (off by default) artists you first heard on the same day. Each layer is normalized so a small artist's one strong tie shows up next to a big artist's many. *Scenes*, groups that belong together, are found with community detection and drawn as shaded, named areas in place of genres. Press play to replay how the web grew year by year. Click an artist to see each connection and why it exists. Below the map, the strongest connections are shown as cards.
- **Artist pages**: lifetime rank, first song you heard, your history with them over time, and top tracks and albums.
- **Playlists**: one click creates a private Spotify playlist from your top tracks for any range, a year's top 100, or Forgotten Favorites. The Playlists page also handles Liked Songs and your own playlists, CSV, JSON and XSPF downloads, and transfers to Apple Music, TIDAL or YouTube Music.
- **Links everywhere**: song and album titles open on Spotify, falling back to a Spotify search for plays without an ID. Artist names open their page here.
- **Now playing**: a floating badge on every page shows what you're playing on Spotify right now (or what you played last, including a song you paused and left, which Spotify never logs) and updates live. Click it to open a full-screen player with your history with that song: when you first heard it, plays and all-time rank, which of your playlists it's in, release date and how soon you found it, when you first heard the artist, how it ranks among their songs you've played (and whether it's practically the only one), its peak month, the hours you play it, and more.
- **Player controls**: play/pause on the badge; previous, next and seek in the full-screen player, with the device it's playing on. Every track row in the app (top lists, History, Rewind, Rediscover, artist pages) has an add-to-queue button. Controls need Spotify Premium and an active device.
- **Data & Sync**: import the privacy export (ZIP or JSON), keep up to date via `Bun.cron`, and watch artwork and artist photos fill in.

## Why it works this way (the 2026 Spotify API)

Spotify's Web API has narrowed a lot. This app is designed around what's still available:

| Limitation | What this app does |
| --- | --- |
| `/me/top` only has fixed ~4 week / ~6 month / ~1 year windows, and no top albums or top playlists | Computes rankings itself from a local play log, for any range. Spotify's own lists are still shown on **Spotify's Top**. |
| `/me/player/recently-played` returns only the last 50 plays | **Imports Spotify's Extended Streaming History export** (every stream since your account was created), then polls recently-played with `Bun.cron` to stay current. |
| The export doesn't record the playlist a song was played from | Synced plays keep their `context`, so "top playlists" builds up from the day you start syncing. |
| Feb 2026 Dev Mode rules: no batch endpoints, playlist items only for playlists you own or collaborate on, Premium required, 5 users | Looks up tracks one at a time with a cache and a small per-sync budget, and labels playlists it can't read. Album art comes from oEmbed instead. |
| A daily per-app cap on catalog lookups (in practice ~500 `/tracks` calls a day, shared by all users) | A `QUOTA_EXCEEDED` or long-`Retry-After` 429 pauses that endpoint family (stored in SQLite, so restarts respect it) until `Retry-After`, or 01:00 UTC if none is given. Other endpoints, like recently-played, keep working. |
| No push API for playback | The badge polls this server, which asks `/me/player/currently-playing` at most every 4 seconds per user however many tabs are open, on its own rate-limit bucket so it can't pause the sync. Song stats come from the local log. "In your playlists" uses a daily index of your own playlists that only re-reads ones whose `snapshot_id` changed. |
| Loopback redirect URIs must be IPs | Defaults to `http://127.0.0.1:44100`, not `localhost`. |

## Spotify app setup

1. Go to [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard), create an app, and choose **Web API**.
2. Add the redirect URI `http://127.0.0.1:44100/auth/spotify/callback`.
3. Run `bun run setup`, or copy `.env.example` to `.env` and fill it in.

Scopes requested: `user-read-recently-played user-read-currently-playing user-read-playback-state user-modify-playback-state user-top-read user-library-read playlist-read-private playlist-read-collaborative playlist-modify-private`. The only write is creating private playlists when you ask, so accounts connected before that feature are asked to reconnect the first time they create one. Likewise, accounts connected before the now-playing badge show their last play, with a link to reconnect for live updates, and accounts connected before player controls are asked to reconnect to use them.

## Getting your full history

1. Open [spotify.com/account/privacy](https://www.spotify.com/account/privacy/) and request **Extended streaming history**. Spotify says it can take up to 30 days; it's usually faster.
2. Upload `my_spotify_data.zip` on **Data & Sync**, or run `bun run import ~/Downloads/my_spotify_data.zip`.
3. Album art for every played track is fetched in the background from Spotify's public oEmbed endpoint (the link-preview service), which needs no token and doesn't count against the Web API quota. It takes about 3 hours for ~40k tracks.
4. ISRCs, album links and artist photos need the Web API, so they're looked up a few at a time each sync, most-played first. **Data & Sync** shows progress.

Imports run on a Bun Worker, so a decade of history (around 300k streams, about 5 seconds) doesn't stall the server. Dashboard queries are cached until the data changes.

Both the extended format (`Streaming_History_Audio_*.json`) and the basic one-year format (`StreamingHistory_music_*.json`) are supported. Re-imports are idempotent. A play seen by both the export and the sync is stored only once.

Days, hours and "today" are in each user's own time zone, which their browser reports in a cookie. When it changes (say, after a move), that user's plays are re-filed with one SQL update per daylight-saving period, about half a second for 250k plays.

## Transfers

On **Transfer**, pick a source (Liked Songs, a playlist you own, your top tracks for a range, a Rewind year, or Forgotten Favorites), then either:

- **Download** it as CSV (title, artist, album, ISRC), JSON, or XSPF. Most transfer tools accept these.
- **Send it to a service.** Tracks are matched by ISRC first, then by search. Each transfer runs as a background job with a per-track match report.
  - **Apple Music**: matches by ISRC, then searches by artist and title (search results by other artists are rejected). Creates a playlist in your library. Setup is below.
  - **TIDAL**: set `TIDAL_CLIENT_ID`/`TIDAL_CLIENT_SECRET` ([developer.tidal.com](https://developer.tidal.com)). Supports ISRC lookup.
  - **YouTube Music**: set `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (enable the YouTube Data API v3). Search only. The default quota allows roughly 60 tracks per day.

### Apple Music setup

Apple Music doesn't use an OAuth redirect. The server signs a short-lived **developer token** (an ES256 JWT) with your MusicKit key. **MusicKit JS** in the browser trades it for a **Music User Token** when you sign in, and that token is stored encrypted like the other connections.

1. Join the Apple Developer Program ($99/yr). You also need an active Apple Music subscription to write playlists.
2. In [Certificates, IDs & Profiles](https://developer.apple.com/account/resources/identifiers/list/musicId), create a **Media ID**, then under [Keys](https://developer.apple.com/account/resources/authkeys/list) create a key with **Media Services (MusicKit)** enabled. Download the `.p8` file. Apple only lets you download it once.
3. Add to `.env`:
   ```sh
   APPLE_MUSIC_TEAM_ID=ABCDE12345          # top right of the developer portal
   APPLE_MUSIC_KEY_ID=XYZ987WVU6           # shown next to the key
   APPLE_MUSIC_PRIVATE_KEY_PATH=./secrets/AuthKey_XYZ987WVU6.p8
   ```
4. Go to **Transfer → Connect Apple Music → Sign in with Apple Music**.

The developer token includes an `origin` claim for `APP_ORIGIN`, so it only works from this app's pages. Music User Tokens can't be refreshed and expire after about six months. When that happens, the transfer stops with a "reconnect Apple Music" message.

Adding a service means implementing `Destination` in `app/lib/transfer/` and registering it in `destinations.ts`.

> The Apple Music, TIDAL and YouTube adapters follow the current public API docs and are covered by tests with mocked APIs, but haven't been run against live accounts. Expect to adjust request details the first time you connect.

## What's used from the stack

**Bun**: `Bun.serve` (with a native `routes` entry for `/healthz`), `bun:sqlite` (WAL, `PRAGMA data_version` for cross-connection cache invalidation), a `Worker` for imports, in-process `Bun.cron` for syncing, `Bun.inflateSync` for a small ZIP reader (since `Bun.Archive` handles tar but not ZIP), `Bun.Glob` in the import CLI, `bun test`, `bun run --parallel`, automatic `.env` loading, and native **Temporal** for date math.

**Remix 3**: typed route map (`remix/routes`), controllers and middleware, server-rendered components with `clientEntry()` islands (range picker, pending forms, live job and enrichment progress, MusicKit sign-in), Navigation API–enhanced links and forms, `remix/auth` with a custom Spotify OAuth/PKCE provider, session and auth middleware, `cop()` cross-origin protection, and an on-demand asset server (no bundler).

**Styling**: Tailwind v4 (CSS-first `@theme`, `@utility`, OKLCH tokens), placed in a cascade layer next to Remix's `rmx` layer. Charts are server-rendered SVG with no client JS.

## Layout

```txt
server.ts                 Bun.serve + Bun.cron sync + graceful shutdown
app/routes.ts             typed URL contract (also used by browser modules)
app/router.ts             middleware stack + controller mapping
app/actions/              controllers + route-owned pages
app/ui/                   shared layout, SVG charts; ui/public/ = hydrated client entries
app/lib/                  db, cache, crypto, Spotify client/provider, history import, sync, enrichment,
                          stats, rewind, rediscover, artist profiles, transfer destinations
scripts/                  setup, import, sync, demo
docs/screenshots/         generated from `bun run demo`
test/                     bun test: parsing, history paging, stats, insights, enrichment, crypto, Apple Music, OAuth + routes
```

## Commands

```sh
bun run dev        # Tailwind watcher + bun --watch server
bun run start      # production (minified CSS, fingerprinted assets)
bun run demo       # generated data, no Spotify needed
bun run lan        # HTTPS on your LAN IP (self-signed cert) so other devices can use it
bun run import <zip|dir|json…>
bun run sync       # one-off sync (usable from an OS scheduler)
bun test
bun run typecheck  # TypeScript 7
```

OAuth tokens are encrypted at rest (AES-256-GCM, key derived from `SESSION_SECRET`). Rotating the secret signs everyone out and requires reconnecting.
