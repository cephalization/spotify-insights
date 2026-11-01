import { env } from '../../env.ts'
import { appleMusicCredentialsFromEnv, createAppleMusicDestination } from './apple-music.ts'
import { SPOTIFY_DESTINATION_ID, spotifyDestination } from './spotify.ts'
import { createTidalDestination } from './tidal.ts'
import type { Destination } from './types.ts'
import { createYouTubeDestination } from './youtube.ts'

// Destinations are only enabled when their client credentials are present in .env.
// Adding a service = implementing Destination and registering it here.

export const DESTINATION_INFO = {
  apple: {
    name: 'Apple Music',
    env: 'APPLE_MUSIC_TEAM_ID / APPLE_MUSIC_KEY_ID / APPLE_MUSIC_PRIVATE_KEY_PATH',
    docs: 'https://developer.apple.com/account/resources/authkeys/list',
  },
  tidal: { name: 'TIDAL', env: 'TIDAL_CLIENT_ID / TIDAL_CLIENT_SECRET', docs: 'https://developer.tidal.com' },
  youtube: {
    name: 'YouTube Music',
    env: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET',
    docs: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com',
  },
} as const

export type DestinationId = keyof typeof DESTINATION_INFO

const appleMusicCredentials = appleMusicCredentialsFromEnv()

export const destinations: Partial<Record<DestinationId, Destination>> = {
  apple: appleMusicCredentials && createAppleMusicDestination(appleMusicCredentials),
  tidal: env.tidal && createTidalDestination(env.tidal),
  youtube: env.google && createYouTubeDestination(env.google),
}

export function getDestination(id: string): Destination | undefined {
  return id === SPOTIFY_DESTINATION_ID ? spotifyDestination : destinations[id as DestinationId]
}

export function destinationName(id: string) {
  return id === SPOTIFY_DESTINATION_ID ? spotifyDestination.name : (DESTINATION_INFO[id as DestinationId]?.name ?? id)
}
