import { formData } from 'remix/middleware/form-data'
import { createController } from 'remix/router'

import {
  getNowPlaying,
  getTrackStory,
  nextPollMs,
  parseCommand,
  runCommand,
  warmPlaylistIndex,
  type CommandResult,
  type NowPlaying,
  type TrackStory,
} from '../../lib/now-playing.ts'
import { requireUser } from '../../middleware/auth.ts'
import { routes } from '../../routes.ts'

export interface NowPlayingPayload {
  nowPlaying: NowPlaying
  /** Sent when the song differs from the one the browser says it has (`?have=`), or with `?story=1`. */
  story?: TrackStory
  pollMs: number
}

export default createController(routes.nowPlaying, {
  middleware: [requireUser()],
  actions: {
    async status(context) {
      let userId = context.auth.identity.id
      let { searchParams } = context.url
      let nowPlaying = await getNowPlaying(userId)
      let payload: NowPlayingPayload = { nowPlaying, pollMs: nextPollMs(nowPlaying) }
      let track = nowPlaying.track
      if (track && (searchParams.get('story') === '1' || searchParams.get('have') !== track.key)) {
        payload.story = getTrackStory(userId, track)
        warmPlaylistIndex(userId, nowPlaying)
      }
      return Response.json(payload, { headers: { 'cache-control': 'private, no-store' } })
    },

    command: {
      middleware: [formData()],
      async handler(context) {
        let command = parseCommand(context.get(FormData) ?? new FormData())
        if (!command) return Response.json({ ok: false, error: 'Unknown command.' } satisfies CommandResult, { status: 400 })
        let result = await runCommand(context.auth.identity.id, command)
        return Response.json(result, { status: result.ok ? 200 : 409, headers: { 'cache-control': 'no-store' } })
      },
    },
  },
})
