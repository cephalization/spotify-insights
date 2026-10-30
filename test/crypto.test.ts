import { expect, test } from 'bun:test'

import { decryptJson, encryptJson } from '../app/lib/crypto.ts'

test('token bundles round-trip through AES-GCM and are not stored in plaintext', async () => {
  let tokens = { accessToken: 'secret-access', refreshToken: 'secret-refresh' }
  let sealed = await encryptJson(tokens)
  expect(sealed).not.toContain('secret')
  expect(await decryptJson(sealed)).toEqual(tokens)
  expect(await encryptJson(tokens)).not.toBe(sealed) // fresh IV each time
})
