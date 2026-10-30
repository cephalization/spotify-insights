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
