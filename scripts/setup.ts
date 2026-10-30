// Interactive setup: writes .env and checks every credential against the real API before saving.
// Usage: bun run setup

import { existsSync } from 'node:fs'

import { importP8, signDeveloperToken } from '../app/lib/transfer/apple-music.ts'

const envFile = Bun.file('.env')
let output = (await envFile.exists()) ? await envFile.text() : await Bun.file('.env.example').text()

const bold = (text: string) => `\x1b[1m${text}\x1b[0m`
const dim = (text: string) => `\x1b[2m${text}\x1b[0m`
const ok = (text: string) => console.log(`  \x1b[32m✓\x1b[0m ${text}`)
const fail = (text: string) => console.log(`  \x1b[31m✗\x1b[0m ${text}`)

function current(name: string) {
  return output.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1]?.trim() ?? ''
}

function set(name: string, value: string) {
  let line = new RegExp(`^#?\\s*${name}=.*$`, 'm')
  output = line.test(output) ? output.replace(line, `${name}=${value}`) : `${output.trimEnd()}\n${name}=${value}\n`
}

function ask(question: string, fallback = '') {
  let shown = fallback ? dim(` [${fallback.length > 14 ? `${fallback.slice(0, 6)}…${fallback.slice(-4)}` : fallback}]`) : ''
  return prompt(`  ${question}${shown}:`)?.trim() || fallback
}

function confirm(question: string, defaultYes = false) {
  let answer = prompt(`  ${question} ${dim(defaultYes ? '[Y/n]' : '[y/N]')}`)?.trim().toLowerCase()
  return answer ? answer.startsWith('y') : defaultYes
}

const origin = current('APP_ORIGIN') || 'http://127.0.0.1:44100'

// ── Spotify ─────────────────────────────────────────────────────────────────────────────────────
console.log(`
${bold('♫ Spotify Insights setup')}

${bold('1. Spotify app')} ${dim('(required)')}
  Open https://developer.spotify.com/dashboard → Create app → select "Web API".
  Redirect URI:  ${bold(`${origin}/auth/spotify/callback`)}
`)

while (true) {
  let clientId = ask('Client ID', current('SPOTIFY_CLIENT_ID'))
  let clientSecret = ask('Client secret', current('SPOTIFY_CLIENT_SECRET'))
  if (!clientId || !clientSecret) {
    fail('Both are required.')
    continue
  }
  // A client-credentials grant proves the ID/secret pair is valid without any user involved.
  let response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  }).catch((error: Error) => ({ ok: false, status: 0, text: async () => error.message }) as Response)
  if (response.ok) {
    ok('Spotify accepted these credentials')
    set('SPOTIFY_CLIENT_ID', clientId)
    set('SPOTIFY_CLIENT_SECRET', clientSecret)
    break
  }
  fail(`Spotify rejected them (${response.status}): ${await response.text()}`)
  if (!confirm('Try again?', true)) break
}

if (!current('SESSION_SECRET')) {
  // Keep the secret the server may already have auto-generated, so existing sessions and tokens survive.
  let generated = Bun.file('data/.session-secret')
  set('SESSION_SECRET', (await generated.exists()) ? (await generated.text()).trim() : crypto.getRandomValues(new Uint8Array(32)).toBase64())
  ok('Saved SESSION_SECRET')
}

// ── Apple Music ─────────────────────────────────────────────────────────────────────────────────
console.log(`
${bold('2. Apple Music transfers')} ${dim('(optional, needs the $99/yr Apple Developer Program)')}
  developer.apple.com → Certificates, IDs & Profiles → Identifiers → Media IDs (+)
  then Keys (+) → enable "Media Services (MusicKit)" → download the .p8 (only once!)
`)

if (confirm('Configure Apple Music now?', Boolean(current('APPLE_MUSIC_KEY_ID')))) {
  while (true) {
    let teamId = ask('Team ID (top right of the developer portal)', current('APPLE_MUSIC_TEAM_ID'))
    let keyId = ask('Key ID', current('APPLE_MUSIC_KEY_ID'))
    let keyPath = ask('Path to AuthKey_XXXX.p8', current('APPLE_MUSIC_PRIVATE_KEY_PATH'))
    if (!existsSync(keyPath)) {
      fail(`No file at ${keyPath}`)
      if (confirm('Try again?', true)) continue
      break
    }
    try {
      // Sign a developer token and use it for a real catalog lookup. Any ISRC works; this checks auth.
      let { token } = await signDeveloperToken({ teamId, keyId }, await importP8(await Bun.file(keyPath).text()))
      let response = await fetch('https://api.music.apple.com/v1/catalog/us/songs?filter[isrc]=GBAHS1600463', {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!response.ok) throw new Error(`Apple Music API returned ${response.status}: ${await response.text()}`)
      ok('Apple Music accepted the developer token')
      set('APPLE_MUSIC_TEAM_ID', teamId)
      set('APPLE_MUSIC_KEY_ID', keyId)
      set('APPLE_MUSIC_PRIVATE_KEY_PATH', keyPath)
      break
    } catch (error) {
      fail((error as Error).message)
      if (!confirm('Try again?', true)) break
    }
  }
}

await Bun.write('.env', output)
console.log(`
  ${bold('Saved .env.')} Start the app with ${bold('bun run dev')} and open ${origin}
  ${dim('TIDAL and YouTube credentials can be added to .env by hand; see README.md.')}
`)
