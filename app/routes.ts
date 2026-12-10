import { get, post, route } from 'remix/routes'

// The URL contract. Shared with browser modules (allowed by the asset server) for typed hrefs.
export const routes = route({
  assets: get('/assets/*path'),
  home: get('/'),

  auth: {
    login: get('/auth/spotify'),
    callback: get('/auth/spotify/callback'),
    logout: post('/logout'),
  },

  dashboard: {
    index: get('/dashboard'),
    spotifyTop: get('/dashboard/spotify-top'),
  },

  rewind: {
    index: get('/rewind'),
    year: get('/rewind/:year'),
  },

  history: {
    index: get('/history'),
    page: get('/history/page.json'),
  },

  nowPlaying: {
    // Polled by the floating badge (app/ui/public/now-playing.tsx).
    status: get('/now-playing.json'),
    // Player controls and "add to queue" (form posts from the badge and track rows).
    command: post('/now-playing/command'),
  },

  web: {
    index: get('/artist-web'),
  },

  explore: {
    rediscover: get('/rediscover'),
    artist: get('/artists/:name'),
  },

  data: {
    index: get('/data'),
    upload: post('/data/upload'),
    sync: post('/data/sync'),
    enrich: post('/data/enrich'),
    enrichStatus: get('/data/enrich-status.json'),
  },

  transfer: {
    index: get('/transfer'),
    download: get('/transfer/download'),
    start: post('/transfer/start'),
    job: get('/transfer/jobs/:jobId'),
    jobStatus: get('/transfer/jobs/:jobId/status.json'),
    resume: post('/transfer/jobs/:jobId/resume'),
    connect: get('/connect/:service'),
    connectCallback: get('/connect/:service/callback'),
    // MusicKit (Apple Music) posts the Music User Token here instead of using an OAuth redirect.
    connectToken: post('/connect/:service/token'),
    disconnect: post('/connect/:service/disconnect'),
  },
})
