// Serve the app to other devices on your network over HTTPS.
// Usage: bun run lan [ip]
//
// Spotify only allows plain-http redirect URIs for loopback (127.0.0.1), so phones and other computers
// need HTTPS. This generates a self-signed certificate for your LAN IP (and 127.0.0.1) with openssl and
// points .env at it. Browsers will warn about the certificate once per device.

import { networkInterfaces } from 'node:os'

const ip =
  Bun.argv[2] ??
  Object.values(networkInterfaces())
    .flat()
    .find((address) => address && address.family === 'IPv4' && !address.internal && /^(10|172\.(1[6-9]|2\d|3[01])|192\.168)\./.test(address.address))
    ?.address

if (!ip) {
  console.error('Could not find a private LAN IPv4 address. Pass one explicitly: bun run lan 192.168.1.20')
  process.exit(1)
}

const dir = 'data/tls'
await Bun.$`mkdir -p ${dir}`
const cert = `${dir}/cert.pem`
const key = `${dir}/key.pem`
await Bun.$`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 825 \
  -keyout ${key} -out ${cert} -subj ${`/CN=Spotify Insights (${ip})`} \
  -addext ${`subjectAltName=IP:${ip},IP:127.0.0.1,DNS:localhost`}`.quiet()
await Bun.$`chmod 600 ${key}`

const envFile = Bun.file('.env')
let output = (await envFile.exists()) ? await envFile.text() : await Bun.file('.env.example').text()
const port = output.match(/^PORT=(\d+)/m)?.[1] ?? '44100'
const origin = `https://${ip}:${port}`

for (let [name, value] of Object.entries({ HOST: '0.0.0.0', APP_ORIGIN: origin, TLS_CERT_PATH: cert, TLS_KEY_PATH: key })) {
  let line = new RegExp(`^#?\\s*${name}=.*$`, 'm')
  output = line.test(output) ? output.replace(line, `${name}=${value}`) : `${output.trimEnd()}\n${name}=${value}\n`
}
await Bun.write('.env', output)

console.log(`
  ✓ Certificate for ${ip} in ${dir}/
  ✓ .env now serves ${origin} on all interfaces

  In your Spotify app's settings, add this redirect URI:
    ${origin}/auth/spotify/callback

  Then open ${origin} on any device on your network (accept the certificate warning once).
  Use that address on this Mac too: logins started from 127.0.0.1 won't match the redirect.
`)
