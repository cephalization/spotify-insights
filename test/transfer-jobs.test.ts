import { beforeEach, expect, test } from 'bun:test'

import { db } from '../app/lib/db.ts'
import { insertPlays } from '../app/lib/plays.ts'
import { saveConnection } from '../app/lib/transfer/connections.ts'
import { destinations } from '../app/lib/transfer/destinations.ts'
import { getJob, getJobItems, recoverInterruptedJobs, resumeTransfer, startTransfer } from '../app/lib/transfer/jobs.ts'
import { DestinationError, type Destination } from '../app/lib/transfer/types.ts'

const USER = 'mover'

async function settle(jobId: number) {
  for (let i = 0; i < 200; i++) {
    let job = getJob(USER, jobId)!
    if (job.status === 'done' || job.status === 'failed') return job
    await Bun.sleep(5)
  }
  throw new Error('job did not settle')
}

function fakeDestination(failAtMatch: number | null) {
  let state = { matchCalls: 0, created: [] as string[], added: [] as string[], failAt: failAtMatch }
  let destination: Destination = {
    id: 'tidal',
    name: 'Fake',
    notes: '',
    connect: { kind: 'musickit', developerToken: async () => 'dev', verifyUserToken: async () => ({ accountName: null, meta: {} }) },
    openSession: () => ({
      async match(track) {
        state.matchCalls++
        if (state.failAt !== null && state.matchCalls === state.failAt) throw new DestinationError('Daily quota exhausted.', true)
        return track.name === 'unknown' ? null : { id: `dest-${track.name}`, title: track.name, method: 'search' }
      },
      async createPlaylist(name) {
        state.created.push(name)
        return { id: `pl-${state.created.length}`, url: `https://example.test/pl-${state.created.length}` }
      },
      async addTracks(_playlistId, ids) {
        state.added.push(...ids)
      },
    }),
  }
  return { destination, state }
}

beforeEach(async () => {
  for (let table of ['transfer_items', 'transfer_jobs', 'connections', 'plays', 'tracks', 'users']) db.run(`DELETE FROM ${table}`)
  db.query('INSERT INTO users (id) VALUES (?)').run(USER)
  await saveConnection(USER, 'tidal', 'fake', {}, { accessToken: 'token' })
  let now = Date.now()
  insertPlays(
    USER,
    'history',
    ['one', 'two', 'three', 'unknown', 'five'].flatMap((name, rank) =>
      Array.from({ length: 10 - rank }, (_, i) => ({
        playedAt: now - (rank * 100 + i) * 600_000,
        trackUri: null,
        trackName: name,
        artistName: 'Artist',
        albumName: null,
        msPlayed: 200_000,
      })),
    ),
  )
})

test('a fatal destination error keeps matches, and resume finishes into the same playlist', async () => {
  let { destination, state } = fakeDestination(3)
  destinations.tidal = destination

  let source = { kind: 'top' as const, range: 'all', limit: 5 }
  let jobId = startTransfer(USER, source, 'tidal')
  expect(startTransfer(USER, source, 'tidal')).toBe(jobId) // double submit returns the running job

  let failed = await settle(jobId)
  expect(failed).toMatchObject({ status: 'failed', processed: 2, matched: 2 })
  expect(failed.error).toContain('resume')
  expect(state.created).toEqual([])

  state.failAt = null
  expect(resumeTransfer(USER, jobId)).toBe(true)
  let done = await settle(jobId)
  expect(done).toMatchObject({ status: 'done', total: 5, matched: 4, playlistUrl: 'https://example.test/pl-1' })
  // 2 matched before the failure are not re-matched: 3 remaining + the one that threw = 3 more calls.
  expect(state.matchCalls).toBe(3 + 3)
  expect(state.created).toHaveLength(1)
  expect(state.added).toEqual(['dest-one', 'dest-two', 'dest-three', 'dest-five'])
  expect(getJobItems(jobId).map((item) => item.status)).toEqual(['matched', 'matched', 'matched', 'not_found', 'matched'])

  // Resuming a finished job is a no-op.
  expect(resumeTransfer(USER, jobId)).toBe(false)
})

test('jobs interrupted by a restart become resumable', () => {
  db.query("INSERT INTO transfer_jobs (user_id, source, source_name, destination, status) VALUES (?, 'kind=liked', 'Liked', 'tidal', 'matching')").run(USER)
  recoverInterruptedJobs()
  let job = db.query<{ status: string; error: string }, []>('SELECT status, error FROM transfer_jobs').get()!
  expect(job.status).toBe('failed')
  expect(job.error).toContain('Resume')
})
