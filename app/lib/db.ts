import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'

import { env } from '../env.ts'

// Each entry runs once, in order. PRAGMA user_version tracks how many have been applied.
const migrations = [
  /* sql */ `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,               -- Spotify user id
    display_name TEXT,
    image_url TEXT,
    tokens TEXT,                       -- AES-GCM encrypted OAuth token bundle
    last_synced_at INTEGER,            -- ms epoch of the last successful sync
    sync_cursor INTEGER,               -- played_at (ms) of the newest synced play
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
  );

  CREATE TABLE tracks (
    uri TEXT PRIMARY KEY,              -- spotify:track:...
    name TEXT NOT NULL,
    artist_name TEXT NOT NULL,
    artist_uri TEXT,
    album_name TEXT,
    album_uri TEXT,
    isrc TEXT,
    duration_ms INTEGER,
    image_url TEXT,
    enriched_at INTEGER                -- set once we've fetched full metadata from the API
  );

  CREATE TABLE plays (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    played_at INTEGER NOT NULL,        -- ms epoch, when playback ended
    local_day TEXT NOT NULL,           -- YYYY-MM-DD in the user's time zone (see lib/timezone.ts)
    local_hour INTEGER NOT NULL,       -- 0-23
    local_weekday INTEGER NOT NULL,    -- 0 = Monday … 6 = Sunday
    track_uri TEXT,
    track_name TEXT NOT NULL,
    artist_name TEXT NOT NULL,
    album_name TEXT,
    ms_played INTEGER NOT NULL,
    ms_played_estimated INTEGER NOT NULL DEFAULT 0,
    context_type TEXT,                 -- playlist | album | artist | collection ...
    context_uri TEXT,
    source TEXT NOT NULL,              -- history | sync
    skipped INTEGER,
    reason_end TEXT,
    platform TEXT
  );
  CREATE UNIQUE INDEX plays_dedupe ON plays (user_id, played_at, track_name);
  CREATE INDEX plays_user_time ON plays (user_id, played_at);
  CREATE INDEX plays_user_track ON plays (user_id, track_uri, played_at);
  CREATE INDEX plays_user_context ON plays (user_id, context_uri);

  CREATE TABLE contexts (
    uri TEXT PRIMARY KEY,              -- spotify:playlist:... etc.
    type TEXT NOT NULL,
    name TEXT,
    image_url TEXT,
    owner_name TEXT,
    fetched_at INTEGER
  );

  CREATE TABLE imports (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    rows_read INTEGER NOT NULL,
    rows_inserted INTEGER NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
  );

  CREATE TABLE connections (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    service TEXT NOT NULL,             -- tidal | youtube
    account_name TEXT,
    account_meta TEXT,                 -- JSON blob of service-specific details (e.g. country code)
    tokens TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    PRIMARY KEY (user_id, service)
  );

  CREATE TABLE transfer_jobs (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL,              -- serialized TransferSource
    source_name TEXT NOT NULL,
    destination TEXT NOT NULL,
    status TEXT NOT NULL,              -- queued | matching | writing | done | failed
    total INTEGER NOT NULL DEFAULT 0,
    processed INTEGER NOT NULL DEFAULT 0,
    matched INTEGER NOT NULL DEFAULT 0,
    playlist_url TEXT,
    error TEXT,
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
  );

  CREATE TABLE transfer_items (
    job_id INTEGER NOT NULL REFERENCES transfer_jobs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    track_name TEXT NOT NULL,
    artist_name TEXT NOT NULL,
    isrc TEXT,
    status TEXT NOT NULL,              -- pending | matched | not_found | error
    match_method TEXT,                 -- isrc | search
    dest_id TEXT,
    dest_title TEXT,
    error TEXT,
    PRIMARY KEY (job_id, position)
  );
  `,
  /* sql */ `
  CREATE TABLE artists (
    uri TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    image_url TEXT,
    genres TEXT,                       -- JSON array
    fetched_at INTEGER NOT NULL
  );
  CREATE INDEX tracks_artist ON tracks (artist_uri);
  `,
  /* sql */ `
  CREATE INDEX plays_user_artist ON plays (user_id, artist_name, played_at);
  `,
  /* sql */ `
  -- Resumable transfers: the full source track, whether it reached the playlist, and the playlist id.
  ALTER TABLE transfer_items ADD COLUMN track_json TEXT;
  ALTER TABLE transfer_items ADD COLUMN added INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE transfer_jobs ADD COLUMN playlist_id TEXT;
  `,
  /* sql */ `
  -- Small process-wide state that must survive restarts (e.g. Spotify quota pauses).
  CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  -- Artwork from Spotify's oEmbed endpoint: when a track was last tried, so misses aren't retried forever.
  ALTER TABLE tracks ADD COLUMN art_checked_at INTEGER;
  `,
  /* sql */ `
  -- The user's IANA time zone (from their browser). plays.local_* are kept in this zone.
  ALTER TABLE users ADD COLUMN time_zone TEXT;
  `,
  /* sql */ `
  -- Album release date (YYYY, YYYY-MM or YYYY-MM-DD, as Spotify reports it) for the now-playing view.
  ALTER TABLE tracks ADD COLUMN release_date TEXT;

  -- Which of the user's own playlists contain which tracks (see lib/playlist-index.ts). Only playlists
  -- the user owns or collaborates on are readable in Dev Mode.
  CREATE TABLE user_playlists (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    uri TEXT NOT NULL,
    name TEXT NOT NULL,
    image_url TEXT,
    snapshot_id TEXT,                  -- unchanged snapshot = items don't need re-reading
    indexed_at INTEGER,                -- null until its items have been read
    PRIMARY KEY (user_id, uri)
  );
  CREATE TABLE playlist_tracks (
    user_id TEXT NOT NULL,
    playlist_uri TEXT NOT NULL,
    track_uri TEXT NOT NULL,
    PRIMARY KEY (user_id, playlist_uri, track_uri),
    FOREIGN KEY (user_id, playlist_uri) REFERENCES user_playlists (user_id, uri) ON DELETE CASCADE
  ) WITHOUT ROWID;
  CREATE INDEX playlist_tracks_track ON playlist_tracks (user_id, track_uri);
  `,
  // The last track Spotify reported live, so a song paused partway (which never reaches the play
  // log) is still what the badge shows after Spotify drops the idle session.
  `
  CREATE TABLE last_live (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    track_uri TEXT NOT NULL,
    track_name TEXT NOT NULL,
    artist_name TEXT NOT NULL,         -- the first credited artist, as the play log files it
    context_uri TEXT,
    progress_ms INTEGER,
    seen_at INTEGER NOT NULL
  );
  `,
  /* sql */ `
  -- The playlist index now also stores each playlist's tracks in the catalog (for the artist web).
  -- Forget snapshots so the next refresh reads every playlist once more.
  UPDATE user_playlists SET snapshot_id = NULL;
  `,
]

export type DB = Database

/**
 * Restore support: a database uploaded next to the live one as `<name>.restore` (e.g. with
 * `railway volume files upload`) replaces it on the next start, before anything opens it. Stale WAL
 * files are removed so they can't be replayed onto the restored copy. The old file is kept as `.bak`.
 */
export function applyPendingRestore(filename: string) {
  let pending = `${filename}.restore`
  if (!existsSync(pending)) return false
  if (existsSync(filename)) renameSync(filename, `${filename}.bak`)
  for (let suffix of ['-wal', '-shm']) rmSync(`${filename}${suffix}`, { force: true })
  renameSync(pending, filename)
  console.log(`Restored database from ${pending} (previous copy saved as ${filename}.bak)`)
  return true
}

export function openDatabase(filename = env.databasePath): Database {
  if (filename !== ':memory:') {
    mkdirSync(dirname(filename), { recursive: true })
    applyPendingRestore(filename)
  }

  let db = new Database(filename, { create: true, strict: true })
  db.run('PRAGMA journal_mode = WAL')
  db.run('PRAGMA foreign_keys = ON')
  db.run('PRAGMA busy_timeout = 5000')
  migrate(db)
  return db
}

export function migrate(db: Database) {
  let { user_version: version } = db.query<{ user_version: number }, []>('PRAGMA user_version').get()!
  for (let index = version; index < migrations.length; index++) {
    db.transaction(() => {
      db.run(migrations[index]!)
      db.run(`PRAGMA user_version = ${index + 1}`)
    })()
  }
}

export const db = openDatabase(Bun.env.NODE_ENV === 'test' ? ':memory:' : env.databasePath)
