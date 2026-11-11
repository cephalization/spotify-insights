import { db } from '../db.ts'
import { createSpotifyClient } from '../spotify/client.ts'
import { getConnectionToken } from './connections.ts'
import { userTimeZone } from '../timezone.ts'
import { getDestination } from './destinations.ts'
import {
  decodeSource,
  describeSource,
  encodeSource,
  ensureIsrc,
  loadSourceTracks,
  type PortableTrack,
  type TransferSource,
} from './sources.ts'
import { DestinationError, type DestinationSession } from './types.ts'

// Transfers run in-process in the background: load the source tracks, match each on the destination
// (persisting every result so the job page can show progress and a failed job can resume), then create
// the playlist and add tracks in batches, recording what was added.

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
  spotifyUri: string | null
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
              match_method AS matchMethod, json_extract(track_json, '$.spotifyUri') AS spotifyUri,
              dest_title AS destTitle, error
       FROM transfer_items WHERE job_id = ? ORDER BY position`,
    )
    .all(jobId)
}

type JobField = 'status' | 'total' | 'processed' | 'matched' | 'playlist_url' | 'playlist_id' | 'error'

function updateJob(id: number, fields: Partial<Record<JobField, string | number | null>>) {
  let keys = Object.keys(fields)
  db.query(`UPDATE transfer_jobs SET ${keys.map((key) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(
    ...(Object.values(fields) as (string | number | null)[]),
    Date.now(),
    id,
  )
}

const ACTIVE = `status IN ('queued', 'loading', 'matching', 'writing')`
const running = new Set<number>()

/** Starts a transfer, or returns the job already running for the same source and destination. */
export function startTransfer(userId: string, source: TransferSource, destinationId: string): number {
  let encoded = encodeSource(source)
  let existing = db
    .query<{ id: number }, [string, string, string]>(
      `SELECT id FROM transfer_jobs WHERE user_id = ? AND source = ? AND destination = ? AND ${ACTIVE} ORDER BY id DESC LIMIT 1`,
    )
    .get(userId, encoded, destinationId)
  if (existing) return existing.id

  let job = db
    .query<{ id: number }, [string, string, string, string]>(
      `INSERT INTO transfer_jobs (user_id, source, source_name, destination, status)
       VALUES (?, ?, ?, ?, 'queued') RETURNING id`,
    )
    .get(userId, encoded, describeSource(source, userId), destinationId)!
  launch(userId, job.id, source, destinationId)
  return job.id
}

/**
 * Continues a failed or interrupted job: already-matched tracks are kept, failed ones are retried, and
 * tracks are added to the playlist created last time instead of a new one.
 */
export function resumeTransfer(userId: string, jobId: number): boolean {
  let row = db
    .query<{ source: string; destination: string; status: string }, [number, string]>(
      'SELECT source, destination, status FROM transfer_jobs WHERE id = ? AND user_id = ?',
    )
    .get(jobId, userId)
  let source = row && decodeSource(row.source)
  if (!row || !source || row.status !== 'failed' || running.has(jobId)) return false
  updateJob(jobId, { status: 'queued', error: null })
  launch(userId, jobId, source, row.destination)
  return true
}

/** Jobs run in memory, so anything "active" at boot was interrupted by a restart. */
export function recoverInterruptedJobs() {
  db.run(
    `UPDATE transfer_jobs SET status = 'failed', error = 'Interrupted by a server restart. Resume to continue.'
     WHERE ${ACTIVE}`,
  )
}

function launch(userId: string, jobId: number, source: TransferSource, destinationId: string) {
  running.add(jobId)
  // Fire and forget: failures are recorded on the job row.
  void runTransfer(userId, jobId, source, destinationId)
    .catch((error) => {
      console.error(`Transfer ${jobId} crashed`, error)
      updateJob(jobId, { status: 'failed', error: String(error?.message ?? error) })
    })
    .finally(() => running.delete(jobId))
}

interface PendingItem {
  position: number
  trackName: string
  artistName: string
  isrc: string | null
  trackJson: string | null
}

const BATCH = 50

async function runTransfer(userId: string, jobId: number, source: TransferSource, destinationId: string) {
  let destination = getDestination(destinationId)
  if (!destination) throw new Error(`${destinationId} is not configured`)
  let fail = (error: string) => updateJob(jobId, { status: 'failed', error })
  let ownAccount = destination.connect.kind === 'account'
  let connection = ownAccount
    ? { accessToken: '', meta: {} }
    : await getConnectionToken(userId, destination.id, destination.connect.kind === 'oauth' ? destination.connect.provider : undefined)
  if (!connection) throw new Error(`Connect ${destination.name} first`)

  let session: DestinationSession
  try {
    session = await destination.openSession(connection.accessToken, connection.meta, userId)
  } catch (error) {
    if (error instanceof DestinationError) return fail(error.message)
    throw error
  }
  let spotify = createSpotifyClient(userId)

  // 1. Load the source once; a resumed job reuses its stored items.
  let { count } = db.query<{ count: number }, [number]>('SELECT count(*) AS count FROM transfer_items WHERE job_id = ?').get(jobId)!
  if (count === 0) {
    updateJob(jobId, { status: 'loading' })
    let tracks = await loadSourceTracks(userId, source, spotify)
    let insertItem = db.query(
      `INSERT INTO transfer_items (job_id, position, track_name, artist_name, isrc, status, track_json)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
    )
    db.transaction(() => {
      tracks.forEach((track, index) =>
        insertItem.run(jobId, index, track.name, track.artists.join(', '), track.isrc, JSON.stringify(track)),
      )
    })()
    updateJob(jobId, { total: tracks.length })
  }

  // 2. Match everything not matched yet, persisting each result.
  updateJob(jobId, { status: 'matching' })
  let pending = db
    .query<PendingItem, [number]>(
      `SELECT position, track_name AS trackName, artist_name AS artistName, isrc, track_json AS trackJson
       FROM transfer_items WHERE job_id = ? AND status IN ('pending', 'error') ORDER BY position`,
    )
    .all(jobId)
  let updateItem = db.query(
    `UPDATE transfer_items SET status = ?, match_method = ?, dest_id = ?, dest_title = ?, isrc = coalesce(?, isrc), error = ?
     WHERE job_id = ? AND position = ?`,
  )
  let refreshCounts = () =>
    db.run(
      `UPDATE transfer_jobs SET
         processed = (SELECT count(*) FROM transfer_items WHERE job_id = ?1 AND status != 'pending'),
         matched = (SELECT count(*) FROM transfer_items WHERE job_id = ?1 AND status = 'matched'),
         updated_at = ?2
       WHERE id = ?1`,
      [jobId, Date.now()],
    )

  for (let item of pending) {
    let track: PortableTrack = item.trackJson
      ? JSON.parse(item.trackJson)
      : { name: item.trackName, artists: item.artistName.split(', '), album: null, isrc: item.isrc, durationMs: null, spotifyUri: null }

    // ISRC lookup is best effort: if Spotify is rate-limited, still try the destination's search.
    // A playlist on Spotify itself uses the track's URI, so it needn't spend a request on this.
    if (!ownAccount) {
      try {
        track = await ensureIsrc(track, spotify)
      } catch (error) {
        console.warn(`[transfer ${jobId}] ISRC lookup failed: ${(error as Error).message}`)
      }
    }

    try {
      let match = await session.match(track)
      updateItem.run(match ? 'matched' : 'not_found', match?.method ?? null, match?.id ?? null, match?.title ?? null, track.isrc, null, jobId, item.position)
    } catch (error) {
      if (error instanceof DestinationError && error.fatal) {
        refreshCounts()
        return fail(`${error.message} Matches so far are saved; resume to continue.`)
      }
      updateItem.run('error', null, null, null, track.isrc, String((error as Error).message ?? error), jobId, item.position)
    }
    refreshCounts()
  }

  // 3. Write: reuse the playlist from a previous attempt, and add only what isn't there yet.
  let toAdd = db
    .query<{ position: number; destId: string }, [number]>(
      `SELECT position, dest_id AS destId FROM transfer_items
       WHERE job_id = ? AND status = 'matched' AND added = 0 ORDER BY position`,
    )
    .all(jobId)
  let alreadyAdded = new Set(
    db
      .query<{ destId: string }, [number]>(`SELECT dest_id AS destId FROM transfer_items WHERE job_id = ? AND added = 1`)
      .all(jobId)
      .map((row) => row.destId),
  )
  let job = db
    .query<{ playlistId: string | null; sourceName: string }, [number]>(
      'SELECT playlist_id AS playlistId, source_name AS sourceName FROM transfer_jobs WHERE id = ?',
    )
    .get(jobId)!

  if (!job.playlistId && toAdd.length === 0) return fail('No tracks could be matched; nothing was created.')

  updateJob(jobId, { status: 'writing' })
  let playlistId = job.playlistId
  try {
    if (!playlistId) {
      let playlist = await session.createPlaylist(
        job.sourceName,
        `Created by Spotify Insights on ${new Date().toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: userTimeZone(userId) })}`,
      )
      playlistId = playlist.id
      updateJob(jobId, { playlist_id: playlist.id, playlist_url: playlist.url })
    }

    let markAdded = db.query('UPDATE transfer_items SET added = 1 WHERE job_id = ? AND position = ?')
    for (let index = 0; index < toAdd.length; index += BATCH) {
      let chunk = toAdd.slice(index, index + BATCH)
      // Services reject or double-add repeats, so each destination track is added once.
      let ids = [...new Set(chunk.map((item) => item.destId))].filter((id) => !alreadyAdded.has(id))
      if (ids.length) await session.addTracks(playlistId, ids)
      ids.forEach((id) => alreadyAdded.add(id))
      db.transaction(() => chunk.forEach((item) => markAdded.run(jobId, item.position)))()
    }
  } catch (error) {
    return fail(`${(error as Error).message} Resume to finish adding tracks to the same playlist.`)
  }
  updateJob(jobId, { status: 'done' })
}
