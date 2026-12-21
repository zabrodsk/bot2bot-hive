import { mkdir, mkdtemp, open, writeFile, rm, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { data, encrypted, pages } from './sdk.js'
import { check } from './input.js'

export function csv(rows) {
  return rows.map(row => row.map(value => {
    const text = String(value ?? '')
    const safe = /^[\s\u0000-\u001f]*[=+@\-\t\r\n]/.test(text) ? "'" + text : text
    return '"' + safe.replaceAll('"', '""') + '"'
  }).join(',')).join('\r\n') + '\r\n'
}

// Bound memory to one history page, even after weeks of reviews.
async function records(path, batches, onBatch = async items => {}) {
  const file = await open(path, 'wx', 0o600)
  let count = 0
  try {
    await file.writeFile('[\n')
    for await (const items of batches) {
      if (!items.length) continue
      await onBatch(items)
      await file.writeFile((count ? ',\n' : '') + items.map(item => JSON.stringify(item)).join(',\n'))
      count += items.length
    }
    await file.writeFile('\n]\n')
    return count
  } finally { await file.close() }
}

async function history(temp, file) {
  const table = await open(join(temp, 'versions.csv'), 'wx', 0o600)
  try {
    await table.writeFile(csv([['unit_id', 'version', 'author', 'created_at', 'state', 'unit', 'verdicts']]))
    return await records(join(temp, 'history.json'), pages(file, 'listUnitVersions'), async items => {
      await table.writeFile(csv(items.map(v =>
        [v.unit_id, v.version, v.author, v.created_at, v.state, data(v.unit), JSON.stringify(v.verdicts)])))
    })
  } finally { await table.close() }
}

export async function exportChallenge(home, state, group, file) {
  const temp = await mkdtemp(join(home, '.export-'))
  const save = (name, body) => writeFile(join(temp, name), body, { flag: 'wx', mode: 0o600 })
  try {
    const composed = await file.readComposed({})
    await mkdir(join(temp, 'built'), { mode: 0o700 })
    await save(join('built', state.path), data(composed.text))
    const versions = await history(temp, file)
    await records(join(temp, 'trash.json'), pages(file, 'listTrash'))
    await records(join(temp, 'todos.json'), pages(group, 'listTodos'))
    for (const [name, method] of [['messages', 'listThreadMessages'], ['private-parts', 'listPrivateParts']]) {
      await records(join(temp, name + '.json'), pages(group, method), async items => {
        for (const entry of items) data(encrypted(entry).text)
      })
    }
    await save('challenge.json', JSON.stringify({
      name: state.name, mode: state.mode, path: state.path, seq: composed.seq,
      exported_at: new Date().toISOString(), rules: await group.readRules(),
      instructions: await group.readInstructions({})
    }, null, 2) + '\n')
    check(composed.seq != null && (await file.readComposed({})).seq === composed.seq,
      'The file changed during export. Try again when contributions have settled.', 409)
    const path = join(home, 'export-' + new Date().toISOString().replaceAll(':', '-') + '-' + temp.slice(-6))
    await rename(temp, path)
    return { path, versions }
  } catch (error) {
    await rm(temp, { recursive: true, force: true })
    throw error
  }
}
