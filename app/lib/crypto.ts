import { env } from '../env.ts'

// OAuth tokens are encrypted at rest with AES-256-GCM. The key is derived from SESSION_SECRET with
// HKDF so rotating the secret invalidates stored tokens (users just reconnect).

let keyPromise: Promise<CryptoKey> | undefined

function getKey() {
  keyPromise ??= (async () => {
    let material = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(env.sessionSecret),
      'HKDF',
      false,
      ['deriveKey'],
    )
    return crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new TextEncoder().encode('spotify-insights/tokens'),
        info: new Uint8Array(),
      },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  })()
  return keyPromise
}

export async function encryptJson(value: unknown): Promise<string> {
  let iv = crypto.getRandomValues(new Uint8Array(12))
  let plaintext = new TextEncoder().encode(JSON.stringify(value))
  let ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await getKey(), plaintext),
  )
  return `${iv.toBase64({ alphabet: 'base64url' })}.${ciphertext.toBase64({ alphabet: 'base64url' })}`
}

export async function decryptJson<T>(payload: string): Promise<T> {
  let [iv, ciphertext] = payload.split('.')
  if (!iv || !ciphertext) throw new Error('Malformed encrypted payload')
  let plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Uint8Array.fromBase64(iv, { alphabet: 'base64url' }) },
    await getKey(),
    Uint8Array.fromBase64(ciphertext, { alphabet: 'base64url' }),
  )
  return JSON.parse(new TextDecoder().decode(plaintext)) as T
}
