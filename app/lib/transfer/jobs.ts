import { db } from '../db.ts'
import { createSpotifyClient } from '../spotify/client.ts'
import { getConnectionToken } from './connections.ts'
import { getDestination } from './destinations.ts'
import { describeSource, ensureIsrc, encodeSource, loadSourceTracks, type TransferSource } from './sources.ts'
import { DestinationError } from './types.ts'

// Transfers run in-process in the background: load the source tracks, match each on the destination
// (persisting every result so the job page can show progress), then create the playlist in one go.

export type JobStatus = 'queued' | 'loading' | 'matching' | 'writing' | 'done' | 'failed'

export interface TransferJob {
  id: number
  sourceName: string
  destination: string
  status: JobStatus
  total: number
  processed: number
  matched: number
  playlistUrl: string | null
  error: string | null
  createdAt: number
}

export interface TransferItem {
  position: number
  trackName: string
  artistName: string
  isrc: string | null
  status: 'pending' | 'matched' | 'not_found' | 'error'
  matchMethod: string | null
  destTitle: string | null
  error: string | null
}

const JOB_COLUMNS = `id, source_name AS sourceName, destination, status, total, processed, matched,
  playlist_url AS playlistUrl, error, created_at AS createdAt`

export function getJob(userId: string, id: number): TransferJob | null {
  return db
    .query<TransferJob, [number, string]>(`SELECT ${JOB_COLUMNS} FROM transfer_jobs WHERE id = ? AND user_id = ?`)
    .get(id, userId)
}

export function listJobs(userId: string): TransferJob[] {
  return db
    .query<TransferJob, [string]>(`SELECT ${JOB_COLUMNS} FROM transfer_jobs WHERE user_id = ? ORDER BY id DESC LIMIT 20`)
    .all(userId)
}

export function getJobItems(jobId: number): TransferItem[] {
  return db
    .query<TransferItem, [number]>(
      `SELECT position, track_name AS trackName, artist_name AS artistName, isrc, status,
              match_method AS matchMethod, dest_title AS destTitle, error
       FROM transfer_items WHERE job_id = ? ORDER BY position`,
    )
    .all(jobId)
}

function updateJob(id: number, fields: Partial<Record<'status' | 'total' | 'processed' | 'matched' | 'playlist_url' | 'error', unknown>>) {
  let keys = Object.keys(fields)
  db.query(`UPDATE transfer_jobs SET ${keys.map((key) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(
    ...(Object.values(fields) as (string | number | null)[]),
    Date.now(),
    id,
  )
}

export function startTransfer(userId: string, source: TransferSource, destinationId: string): number {
  let job = db
    .query<{ id: number }, [string, string, string, string]>(
      `INSERT INTO transfer_jobs (user_id, source, source_name, destination, status)
       VALUES (?, ?, ?, ?, 'queued') RETURNING id`,
    )
    .get(userId, encodeSource(source), describeSource(source, userId), destinationId)!

  // Fire and forget: failures are recorded on the job row.
  void runTransfer(userId, job.id, source, destinationId).catch((error) => {
    console.error(`Transfer ${job.id} crashed`, error)
    updateJob(job.id, { status: 'failed', error: String(error?.message ?? error) })
  })
  return job.id
}

async function runTransfer(userId: string, jobId: number, source: TransferSource, destinationId: string) {
  let destination = getDestination(destinationId)
  if (!destination) throw new Error(`${destinationId} is not configured`)
  let connection = await getConnectionToken(
    userId,
    destination.id,
    destination.connect.kind === 'oauth' ? destination.connect.provider : undefined,
  )
  if (!connection) throw new Error(`Connect ${destination.name} first`)

  let session = await destination.openSession(connection.accessToken, connection.meta)
  let spotify = createSpotifyClient(userId)

  updateJob(jobId, { status: 'loading' })
  let tracks = await loadSourceTracks(userId, source, spotify)

  let insertItem = db.query(
    `INSERT INTO transfer_items (job_id, position, track_name, artist_name, isrc, status) VALUES (?, ?, ?, ?, ?, 'pending')`,
  )
  db.transaction(() => {
    tracks.forEach((track, index) =>
      insertItem.run(jobId, index, track.name, track.artists.join(', '), track.isrc),
    )
  })()
  updateJob(jobId, { status: 'matching', total: tracks.length })

  let updateItem = db.query(
    `UPDATE transfer_items SET status = ?, match_method = ?, dest_id = ?, dest_title = ?, isrc = coalesce(?, isrc), error = ?
     WHERE job_id = ? AND position = ?`,
  )
  let matchedIds: string[] = []

  for (let [index, original] of tracks.entries()) {
    let track = original
    try {
      track = await ensureIsrc(original, spotify)
      let match = await session.match(track)
      if (match) matchedIds.push(match.id)
      updateItem.run(match ? 'matched' : 'not_found', match?.method ?? null, match?.id ?? null, match?.title ?? null, track.isrc, null, jobId, index)
    } catch (error) {
      if (error instanceof DestinationError && error.fatal) {
        updateJob(jobId, { status: 'failed', error: error.message, processed: index, matched: matchedIds.length })
        return
      }
      updateItem.run('error', null, null, null, track.isrc, String((error as Error).message ?? error), jobId, index)
    }
    updateJob(jobId, { processed: index + 1, matched: matchedIds.length })
  }

  if (matchedIds.length === 0) {
    updateJob(jobId, { status: 'failed', error: 'No tracks could be matched; nothing was created.' })
    return
  }

  updateJob(jobId, { status: 'writing' })
  let job = getJob(userId, jobId)!
  let playlist = await session.createPlaylist(
    job.sourceName,
    `Transferred from Spotify by spotify-insights on ${new Date().toLocaleDateString('en-US')}`,
  )
  updateJob(jobId, { playlist_url: playlist.url })
  // Deduplicate while keeping order; services reject or double-add repeats.
  await session.addTracks(playlist.id, [...new Set(matchedIds)])
  updateJob(jobId, { status: 'done' })
}
