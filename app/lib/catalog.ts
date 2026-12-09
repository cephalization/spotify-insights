import { bumpDataVersion } from './cache.ts'
import { db } from './db.ts'
import { pickImage } from './spotify/client.ts'
import type { SpotifyPlaylist, SpotifyTrack } from './spotify/types.ts'

// Local cache of track and context (playlist/album) metadata, so the dashboard never needs
// to call Spotify while rendering.

const upsertTrackQuery = db.query(
  `INSERT INTO tracks (uri, name, artist_name, artist_uri, album_name, album_uri, isrc, duration_ms, image_url, release_date, enriched_at)
   VALUES ($uri, $name, $artist, $artistUri, $album, $albumUri, $isrc, $duration, $image, $released, $now)
   ON CONFLICT (uri) DO UPDATE SET
     name = $name, artist_name = $artist, artist_uri = $artistUri, album_name = $album,
     album_uri = $albumUri, isrc = coalesce($isrc, isrc), duration_ms = $duration,
     image_url = coalesce($image, image_url), release_date = coalesce($released, release_date), enriched_at = $now`,
)

export function upsertTrack(track: SpotifyTrack) {
  upsertTrackQuery.run({
    uri: track.uri,
    name: track.name,
    artist: track.artists.map((artist) => artist.name).join(', '),
    artistUri: track.artists[0]?.uri ?? null,
    album: track.album?.name ?? null,
    albumUri: track.album?.uri ?? null,
    isrc: track.external_ids?.isrc ?? null,
    duration: track.duration_ms,
    image: pickImage(track.album?.images, 64),
    released: track.album?.release_date ?? null,
    now: Date.now(),
  })
  bumpDataVersion()
}

export function getTrackIsrc(uri: string): string | null {
  return db.query<{ isrc: string | null }, [string]>('SELECT isrc FROM tracks WHERE uri = ?').get(uri)?.isrc ?? null
}

export function upsertPlaylistContext(playlist: SpotifyPlaylist) {
  db.query(
    `INSERT INTO contexts (uri, type, name, image_url, owner_name, fetched_at)
     VALUES (?, 'playlist', ?, ?, ?, ?)
     ON CONFLICT (uri) DO UPDATE SET name = excluded.name, image_url = excluded.image_url,
       owner_name = excluded.owner_name, fetched_at = excluded.fetched_at`,
  ).run(
    playlist.uri,
    playlist.name,
    pickImage(playlist.images, 64),
    playlist.owner.display_name ?? playlist.owner.id,
    Date.now(),
  )
  bumpDataVersion()
}

/** Remember that a context couldn't be resolved (e.g. a deleted or private playlist) so we stop retrying. */
export function markContextUnavailable(uri: string, type: string) {
  db.query(
    `INSERT INTO contexts (uri, type, fetched_at) VALUES (?, ?, ?)
     ON CONFLICT (uri) DO UPDATE SET fetched_at = excluded.fetched_at`,
  ).run(uri, type, Date.now())
  bumpDataVersion()
}

export function upsertArtist(artist: { uri: string; name: string; images?: { url: string; width: number | null }[]; genres?: string[] }) {
  db.query(
    `INSERT INTO artists (uri, name, image_url, genres, fetched_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (uri) DO UPDATE SET name = excluded.name, image_url = excluded.image_url,
       genres = excluded.genres, fetched_at = excluded.fetched_at`,
  ).run(artist.uri, artist.name, pickImage(artist.images, 160), JSON.stringify(artist.genres ?? []), Date.now())
  bumpDataVersion()
}
