import assert from 'node:assert/strict'
import { access, mkdir, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { prepare } from './prepare.mjs'

const sdk = process.argv[2]
if (!sdk) throw new Error('Provide the local simulator SDK archive.')
const { root, cleanup } = await prepare(sdk)
try {
  const { preflight, validate } = await import(pathToFileURL(join(root, 'run.mjs')).href)
  await preflight(root)
  const base = join(root, 'homes')
  await mkdir(base, { mode: 0o700 })
  const homes = ['organiser', 'author', 'peer'].map(id => join(base, id))
  for (const home of homes) await mkdir(home, { mode: 0o700 })
  const relay = 'http://127.0.0.1:31000'
  assert.deepEqual(await validate(base, relay, homes), homes)
  assert.deepEqual(await validate(base, relay, [homes[0]], 1), [homes[0]])
  await assert.rejects(validate(base, relay, [homes[0]]))
  await assert.rejects(validate(base, relay, [root], 1))
  for (const invalid of ['https://example.invalid', 'http://localhost:31000', relay + '/path', 'http://127.0.0.1', 'http://127.0.0.1:0']) {
    await assert.rejects(validate(base, invalid, homes))
  }
  const link = join(base, 'alias')
  await symlink(homes[0], link)
  for (const invalid of [[root, ...homes.slice(1)], [link, ...homes.slice(1)], [homes[0], ...homes.slice(0, 2)]]) {
    await assert.rejects(validate(base, relay, invalid))
  }
} finally { await cleanup() }
await assert.rejects(access(root), { code: 'ENOENT' })
console.log('Offline preflight passed. No simulator scenario was run.')
