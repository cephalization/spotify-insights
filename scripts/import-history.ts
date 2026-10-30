// Import Spotify's privacy export from the terminal.
// Usage: bun run import <my_spotify_data.zip | folder | file.json ...> [--user <spotify user id>]

import { parseArgs } from 'node:util'
import { stat } from 'node:fs/promises'

import { db } from '../app/lib/db.ts'
import { importHistory } from '../app/lib/history/import.ts'
import { isHistoryFileName } from '../app/lib/history/parse.ts'

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  options: { user: { type: 'string', short: 'u' } },
  allowPositionals: true,
})

if (positionals.length === 0) {
  console.error('Usage: bun run import <my_spotify_data.zip | folder | file.json ...> [--user <id>]')
  process.exit(1)
}

const users = db.query<{ id: string; display_name: string | null }, []>('SELECT id, display_name FROM users').all()
const userId = values.user ?? (users.length === 1 ? users[0]!.id : undefined)
if (!userId) {
  console.error(
    users.length === 0
      ? 'No users yet. Start the app and connect Spotify first, so plays can be attributed to your account.'
      : `Multiple users; pass --user. Known: ${users.map((u) => u.id).join(', ')}`,
  )
  process.exit(1)
}

let files: string[] = []
for (let path of positionals) {
  if ((await stat(path)).isDirectory()) {
    for await (let file of new Bun.Glob('**/*.json').scan({ cwd: path, absolute: true })) {
      if (isHistoryFileName(file)) files.push(file)
    }
  } else {
    files.push(path)
  }
}

let total = 0
for (let file of files.sort()) {
  let started = performance.now()
  let result = importHistory(userId, file, await Bun.file(file).bytes())
  for (let entry of result.files) {
    console.log(`${entry.name.padEnd(48)} ${String(entry.read).padStart(7)} rows  ${String(entry.inserted).padStart(7)} new`)
  }
  total += result.inserted
  console.log(`  (${(performance.now() - started).toFixed(0)}ms)`)
}
console.log(`\n✓ ${total.toLocaleString()} new plays imported for ${userId}`)
