import { describe, expect, test } from 'bun:test'
import { deflateRawSync } from 'node:zlib'

import { parseHistoryJson, parseHistoryUpload } from '../app/lib/history/parse.ts'
import { readZip } from '../app/lib/history/zip.ts'

const extended = [
  {
    ts: '2024-05-01T12:00:00Z',
    platform: 'osx',
    ms_played: 185000,
    master_metadata_track_name: 'Windowlicker',
    master_metadata_album_artist_name: 'Aphex Twin',
    master_metadata_album_album_name: 'Windowlicker',
    spotify_track_uri: 'spotify:track:abc',
    reason_end: 'trackdone',
    skipped: false,
  },
  {
    // podcast episode: skipped
    ts: '2024-05-01T13:00:00Z',
    ms_played: 1000,
    master_metadata_track_name: null,
    master_metadata_album_artist_name: null,
    master_metadata_album_album_name: null,
    spotify_track_uri: null,
    episode_name: 'Some Podcast',
  },
]

const basic = [{ endTime: '2024-05-02 08:15', artistName: 'Burial', trackName: 'Archangel', msPlayed: 240000 }]

describe('parseHistoryJson', () => {
  test('normalizes extended history and skips non-music rows', () => {
    let plays = parseHistoryJson(JSON.stringify(extended))
    expect(plays).toHaveLength(1)
    expect(plays[0]).toMatchObject({
      playedAt: Date.parse('2024-05-01T12:00:00Z'),
      trackUri: 'spotify:track:abc',
      trackName: 'Windowlicker',
      artistName: 'Aphex Twin',
      msPlayed: 185000,
      skipped: false,
    })
  })

  test('normalizes the basic account-data format', () => {
    let [play] = parseHistoryJson(JSON.stringify(basic))
    expect(play).toMatchObject({ trackUri: null, trackName: 'Archangel', playedAt: Date.parse('2024-05-02T08:15:00Z') })
  })
})

/** Builds a ZIP by hand so the reader is tested against the real on-disk layout. */
function buildZip(files: Record<string, string>, compress = true): Uint8Array {
  let encoder = new TextEncoder()
  let locals: Uint8Array[] = []
  let centrals: Uint8Array[] = []
  let offset = 0

  for (let [name, content] of Object.entries(files)) {
    let nameBytes = encoder.encode(name)
    let raw = encoder.encode(content)
    let data = compress ? new Uint8Array(deflateRawSync(raw)) : raw
    let crc = Bun.hash.crc32(raw)

    let local = new Uint8Array(30 + nameBytes.length + data.length)
    let lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(8, compress ? 8 : 0, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, data.length, true)
    lv.setUint32(22, raw.length, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    local.set(data, 30 + nameBytes.length)

    let central = new Uint8Array(46 + nameBytes.length)
    let cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(10, compress ? 8 : 0, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, data.length, true)
    cv.setUint32(24, raw.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)

    locals.push(local)
    centrals.push(central)
    offset += local.length
  }

  let centralSize = centrals.reduce((sum, c) => sum + c.length, 0)
  let eocd = new Uint8Array(22)
  let ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, centrals.length, true)
  ev.setUint16(10, centrals.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)

  return new Uint8Array(Buffer.concat([...locals, ...centrals, eocd]))
}

describe('ZIP export', () => {
  test('reads stored and deflated entries', () => {
    for (let compress of [true, false]) {
      let zip = buildZip({ 'a.txt': 'hello', 'dir/b.txt': 'world'.repeat(100) }, compress)
      let entries = readZip(zip)
      expect(entries.map((e) => e.name)).toEqual(['a.txt', 'dir/b.txt'])
      expect(new TextDecoder().decode(entries[1]!.read())).toBe('world'.repeat(100))
    }
  })

  test('finds history files inside a privacy export', () => {
    let zip = buildZip({
      'Spotify Extended Streaming History/Streaming_History_Audio_2024.json': JSON.stringify(extended),
      'Spotify Extended Streaming History/Streaming_History_Video_2024.json': '[]',
      'Spotify Extended Streaming History/ReadMeFirst_ExtendedStreamingHistory.pdf': 'pdf',
    })
    let files = parseHistoryUpload('my_spotify_data.zip', zip)
    expect(files).toHaveLength(1)
    expect(files[0]!.plays).toHaveLength(1)
  })

  test('refuses entries that inflate beyond their declared size (zip bomb)', () => {
    let zip = buildZip({ 'Streaming_History_Audio_bomb.json': 'x'.repeat(100_000) })
    // Lie about the uncompressed size in the central directory.
    let view = new DataView(zip.buffer, zip.byteOffset)
    for (let offset = zip.length - 22; offset >= 0; offset--) {
      if (view.getUint32(offset, true) === 0x02014b50) {
        view.setUint32(offset + 24, 1_000, true)
        break
      }
    }
    expect(() => readZip(zip)[0]!.read()).toThrow()
  })
})

test('a pending .restore database replaces the live one and drops stale WAL files', async () => {
  let { applyPendingRestore } = await import('../app/lib/db.ts')
  let dir = `${Bun.env.TMPDIR ?? '/tmp'}/restore-test-${crypto.randomUUID()}`
  let file = `${dir}/insights.sqlite`
  await Bun.write(file, 'old')
  await Bun.write(`${file}-wal`, 'stale')
  await Bun.write(`${file}.restore`, 'new')
  expect(applyPendingRestore(file)).toBe(true)
  expect(await Bun.file(file).text()).toBe('new')
  expect(await Bun.file(`${file}.bak`).text()).toBe('old')
  expect(await Bun.file(`${file}-wal`).exists()).toBe(false)
  expect(applyPendingRestore(file)).toBe(false)
})
