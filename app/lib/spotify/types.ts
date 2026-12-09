// The subset of Spotify Web API shapes this app reads. Written against the post–February 2026
// Development Mode API: no `popularity`, no user `email`/`country`, playlist `tracks` renamed to `items`.

export interface SpotifyImage {
  url: string
  width: number | null
  height: number | null
}

export interface SpotifyUser {
  id: string
  display_name: string | null
  images?: SpotifyImage[]
}

export interface SpotifyArtistRef {
  id: string
  name: string
  uri: string
}

export interface SpotifyAlbumRef {
  id: string
  name: string
  uri: string
  images: SpotifyImage[]
  release_date?: string
}

export interface SpotifyTrack {
  type: 'track'
  id: string
  uri: string
  name: string
  duration_ms: number
  artists: SpotifyArtistRef[]
  album: SpotifyAlbumRef
  external_ids?: { isrc?: string }
  external_urls?: { spotify?: string }
  is_local?: boolean
}

export interface SpotifyEpisode {
  type: 'episode'
  id: string
  uri: string
  name: string
}

export interface SpotifyArtist {
  id: string
  uri: string
  name: string
  genres?: string[]
  images: SpotifyImage[]
}

export interface Paging<T> {
  items: T[]
  next: string | null
  total?: number
  limit: number
  offset?: number
}

export interface SpotifyContext {
  type: string
  uri: string
  href?: string
}

export interface PlayHistoryItem {
  track: SpotifyTrack
  played_at: string
  context: SpotifyContext | null
}

export interface RecentlyPlayedResponse extends Paging<PlayHistoryItem> {
  cursors?: { after?: string; before?: string } | null
}

export interface SpotifyPlaylist {
  id: string
  uri: string
  name: string
  description?: string | null
  collaborative: boolean
  public?: boolean | null
  images?: SpotifyImage[] | null
  owner: { id: string; display_name?: string | null }
  /** Changes whenever the playlist's items change. */
  snapshot_id?: string
  /** Renamed from `tracks` in February 2026; keep both for older apps / extended quota. */
  items?: { total: number }
  tracks?: { total: number }
}

export interface PlaylistItem {
  added_at?: string
  /** Renamed from `track` in February 2026. */
  item?: SpotifyTrack | SpotifyEpisode | null
  track?: SpotifyTrack | SpotifyEpisode | null
}

export interface SavedTrack {
  added_at: string
  track: SpotifyTrack
}

export type TimeRange = 'short_term' | 'medium_term' | 'long_term'

/** GET /me/player/currently-playing. Spotify answers 204 (here: null) when nothing is playing. */
export interface CurrentlyPlaying {
  timestamp: number
  progress_ms: number | null
  is_playing: boolean
  currently_playing_type: 'track' | 'episode' | 'ad' | 'unknown'
  item: SpotifyTrack | SpotifyEpisode | null
  context: SpotifyContext | null
}

/** GET /me/player: currently-playing plus the device and play modes. */
export interface PlaybackState extends CurrentlyPlaying {
  device: { id: string | null; name: string; type: string; volume_percent: number | null; is_active: boolean } | null
  shuffle_state: boolean
  repeat_state: 'off' | 'track' | 'context'
}
