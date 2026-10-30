// Minimal ZIP reader for Spotify's privacy export (my_spotify_data.zip). Bun.Archive handles tar/gzip
// but not ZIP, and the format is simple enough that we read the central directory ourselves. Entries
// are inflated with zlib's raw DEFLATE, capped at their declared size so a crafted archive can't
// balloon memory (zip bomb).

import { inflateRawSync } from 'node:zlib'

/** Spotify's history files are a few MB each; anything near this is not a real export. */
const MAX_ENTRY_BYTES = 256 * 1024 * 1024

export interface ZipEntry {
  name: string
  size: number
  read(): Uint8Array
}

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

export function isZip(bytes: Uint8Array) {
  return bytes.length >= 4 && new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true) === LOCAL_SIGNATURE
}

export function readZip(bytes: Uint8Array): ZipEntry[] {
  let view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  // The end-of-central-directory record sits in the last 64KB + 22 bytes (it may have a comment).
  let eocd = -1
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65_557); offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      eocd = offset
      break
    }
  }
  if (eocd === -1) throw new Error('Not a ZIP file (no end of central directory record)')

  let count = view.getUint16(eocd + 10, true)
  let offset = view.getUint32(eocd + 16, true)
  if (offset === 0xffffffff) throw new Error('ZIP64 archives are not supported')

  let decoder = new TextDecoder()
  let entries: ZipEntry[] = []

  for (let index = 0; index < count; index++) {
    if (view.getUint32(offset, true) !== CENTRAL_SIGNATURE) throw new Error('Corrupt ZIP central directory')

    let method = view.getUint16(offset + 10, true)
    let compressedSize = view.getUint32(offset + 20, true)
    let size = view.getUint32(offset + 24, true)
    let nameLength = view.getUint16(offset + 28, true)
    let extraLength = view.getUint16(offset + 30, true)
    let commentLength = view.getUint16(offset + 32, true)
    let localOffset = view.getUint32(offset + 42, true)
    let name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
    offset += 46 + nameLength + extraLength + commentLength

    if (name.endsWith('/')) continue

    entries.push({
      name,
      size,
      read() {
        if (view.getUint32(localOffset, true) !== LOCAL_SIGNATURE) throw new Error(`Corrupt ZIP entry: ${name}`)
        let localNameLength = view.getUint16(localOffset + 26, true)
        let localExtraLength = view.getUint16(localOffset + 28, true)
        let start = localOffset + 30 + localNameLength + localExtraLength
        let data = bytes.subarray(start, start + compressedSize)
        if (method === 0) return data
        if (method === 8) {
          if (size > MAX_ENTRY_BYTES) throw new Error(`${name} is too large to be a streaming history file`)
          let output = inflateRawSync(data, { maxOutputLength: Math.max(size, 1) })
          if (output.length !== size) throw new Error(`Corrupt ZIP entry: ${name} (size mismatch)`)
          return new Uint8Array(output.buffer, output.byteOffset, output.byteLength)
        }
        throw new Error(`Unsupported ZIP compression method ${method} for ${name}`)
      },
    })
  }

  return entries
}
