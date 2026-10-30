export {}

// Interactive first-run setup: writes .env with your Spotify app credentials and a random secret.
// Usage: bun run setup

const envFile = Bun.file('.env')
const existing = (await envFile.exists()) ? await envFile.text() : await Bun.file('.env.example').text()

function current(name: string) {
  return existing.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1]?.trim() ?? ''
}

function ask(question: string, fallback: string) {
  let answer = prompt(`${question}${fallback ? ` [${fallback.length > 12 ? `${fallback.slice(0, 6)}…` : fallback}]` : ''}:`)
  return answer?.trim() || fallback
}

const appOrigin = current('APP_ORIGIN') || 'http://127.0.0.1:44100'

console.log(`
Spotify Insights setup
──────────────────────
1. Open https://developer.spotify.com/dashboard and create an app (choose "Web API").
2. Add this Redirect URI exactly:  ${appOrigin}/auth/spotify/callback
3. Copy the Client ID and Client Secret below.
`)

const values: Record<string, string> = {
  SPOTIFY_CLIENT_ID: ask('Spotify Client ID', current('SPOTIFY_CLIENT_ID')),
  SPOTIFY_CLIENT_SECRET: ask('Spotify Client Secret', current('SPOTIFY_CLIENT_SECRET')),
  SESSION_SECRET: current('SESSION_SECRET') || crypto.getRandomValues(new Uint8Array(32)).toBase64(),
}

let output = existing
for (let [key, value] of Object.entries(values)) {
  output = new RegExp(`^${key}=.*$`, 'm').test(output)
    ? output.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`)
    : `${output.trimEnd()}\n${key}=${value}\n`
}

await Bun.write('.env', output)
console.log('\n✓ Wrote .env. Start the app with `bun run dev` and open', origin)
