import { insertPlays, recordImport } from '../plays.ts'
import { parseHistoryUpload } from './parse.ts'

export interface ImportResult {
  files: { name: string; read: number; inserted: number }[]
  read: number
  inserted: number
}

export function importHistory(userId: string, name: string, bytes: Uint8Array): ImportResult {
  let files = parseHistoryUpload(name, bytes)
  if (files.length === 0) {
    throw new Error(
      `No streaming history found in ${name}. Expected Streaming_History_Audio_*.json (extended) or StreamingHistory_music_*.json files.`,
    )
  }

  let result: ImportResult = { files: [], read: 0, inserted: 0 }
  for (let file of files) {
    let inserted = insertPlays(userId, 'history', file.plays)
    let shortName = file.name.split('/').at(-1)!
    recordImport(userId, shortName, file.plays.length, inserted)
    result.files.push({ name: shortName, read: file.plays.length, inserted })
    result.read += file.plays.length
    result.inserted += inserted
  }
  return result
}

/**
 * Imports on a Bun Worker. Tests use an in-memory database that a worker can't share, so they import
 * inline.
 */
export async function importHistoryInBackground(userId: string, name: string, bytes: Uint8Array): Promise<ImportResult> {
  if (Bun.env.NODE_ENV === 'test') return importHistory(userId, name, bytes)

  let worker = new Worker(new URL('./import-worker.ts', import.meta.url))
  try {
    let response = await new Promise<import('./import-worker.ts').ImportResponse>((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data)
      worker.onerror = (event) => reject(new Error(event.message))
      worker.postMessage({ userId, name, bytes }, [bytes.buffer as ArrayBuffer])
    })
    if (!response.ok) throw new Error(response.error)
    return response.result
  } finally {
    worker.terminate()
  }
}
