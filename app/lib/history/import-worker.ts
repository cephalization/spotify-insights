// Runs a history import on its own thread with its own SQLite connection (WAL lets the server keep
// reading meanwhile), so a decade-long export doesn't stall requests for several seconds.

import { importHistory, type ImportResult } from './import.ts'

declare const self: Worker

export type ImportRequest = { userId: string; name: string; bytes: Uint8Array }
export type ImportResponse = { ok: true; result: ImportResult } | { ok: false; error: string }

self.onmessage = (event: MessageEvent<ImportRequest>) => {
  let { userId, name, bytes } = event.data
  try {
    postMessage({ ok: true, result: importHistory(userId, name, bytes) } satisfies ImportResponse)
  } catch (error) {
    postMessage({ ok: false, error: (error as Error).message } satisfies ImportResponse)
  }
}
