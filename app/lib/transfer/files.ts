import type { PortableTrack } from './sources.ts'

// Portable file formats. CSV (title, artist, album, ISRC) is accepted by most playlist-transfer tools;
// XSPF is the open playlist standard; JSON keeps everything including Spotify URIs.

export const FILE_FORMATS = {
  json: { label: 'JSON', type: 'application/json', extension: 'json' },
  csv: { label: 'CSV', type: 'text/csv; charset=utf-8', extension: 'csv' },
  xspf: { label: 'XSPF', type: 'application/xspf+xml', extension: 'xspf' },
} as const

export type FileFormat = keyof typeof FILE_FORMATS

export function isFileFormat(value: string): value is FileFormat {
  return value in FILE_FORMATS
}

export function renderFile(format: FileFormat, title: string, tracks: PortableTrack[]): string {
  switch (format) {
    case 'json':
      return JSON.stringify({ title, exportedAt: new Date().toISOString(), tracks }, null, 2)
    case 'csv':
      return [
        ['Track name', 'Artist name', 'Album', 'ISRC', 'Duration (ms)', 'Spotify URI'],
        ...tracks.map((track) => [
          track.name,
          track.artists.join(', '),
          track.album ?? '',
          track.isrc ?? '',
          track.durationMs?.toString() ?? '',
          track.spotifyUri ?? '',
        ]),
      ]
        .map((row) => row.map(csvCell).join(','))
        .join('\r\n')
    case 'xspf':
      return `<?xml version="1.0" encoding="UTF-8"?>
<playlist version="1" xmlns="http://xspf.org/ns/0/">
  <title>${xml(title)}</title>
  <trackList>
${tracks
  .map(
    (track) => `    <track>
      <title>${xml(track.name)}</title>
      <creator>${xml(track.artists.join(', '))}</creator>${track.album ? `\n      <album>${xml(track.album)}</album>` : ''}${track.durationMs ? `\n      <duration>${track.durationMs}</duration>` : ''}${track.isrc ? `\n      <identifier>urn:isrc:${xml(track.isrc)}</identifier>` : ''}${track.spotifyUri ? `\n      <location>${xml(spotifyUrl(track.spotifyUri))}</location>` : ''}
    </track>`,
  )
  .join('\n')}
  </trackList>
</playlist>
`
  }
}

function csvCell(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

function xml(value: string) {
  return value.replace(/[<>&'"]/g, (char) => `&#${char.charCodeAt(0)};`)
}

function spotifyUrl(uri: string) {
  let [, type, id] = uri.split(':')
  return `https://open.spotify.com/${type}/${id}`
}

export function fileName(title: string, format: FileFormat) {
  let slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'playlist'
  return `${slug}.${FILE_FORMATS[format].extension}`
}
