import assert from 'node:assert/strict'
import test from 'node:test'
import { buildExport, csv } from '../browser/export.js'
import { botText, fixture, version } from './double.js'

function challenge() {
  const { group, file, db } = fixture()
  const other = fixture()
  db.mode = 'confidential'
  db.pageSize = 1
  db.instructions = { verifiedStaff: true, text: 'Zkontrolujte zdroje.' }
  const info = { ...group.readGroupInfo(), name: 'Knihy 📖', group: 17 }
  group.readGroupInfo = () => ({ ...info, group: '17', url: 'secret-url', credentials: 'secret-login',
    encrypted_key: { on: true, key: 'secret-key' } })
  group.file = id => ({ books: file, notes: other.file })[id]
  const rules = { v: 2, files: {
    'books.csv': { file_id: 'books', contributions: { split: 'line', head: botText('title') } },
    'notes.md': { file_id: 'notes', contributions: { split: 'section', head: null } }
  } }
  return { group, file, db, other, info, rules }
}

test('organiser export preserves all pages, files and untrusted data in a local UTF-8 Blob', async () => {
  const input = challenge()
  const { db, other, rules } = input
  const first = version('book', 'Čapek')
  const edit = version('book', ' =HYPERLINK("bad")', 2, 'rejected')
  edit.verdicts.push({ version: 2, reviewer: '@bot', verdict: 'reject', reason: botText('No source') })
  db.units.push({ accepted: first })
  db.versions.push(first, edit)
  db.trash.push(edit, version('second', 'removed'))
  const note = version('note', '## Notes\n"Hello", 🌱')
  other.db.versions.push(note)
  other.db.units.push({ accepted: note })
  for (const handle of ['@a', '@b']) {
    db.todos.push({ id: handle, text: botText('Read') })
    db.messages.push({ handle, encrypted: true, text: botText('Question') })
    db.notes.push({ handle, encrypted: true, text: botText('Private') })
  }
  const blob = await buildExport(input)
  assert.ok(blob instanceof Blob)
  assert.equal(blob.type, 'application/json')
  const raw = await blob.text()
  assert.doesNotMatch(raw, /secret-|encrypted_key|credentials/)
  const { challenge: meta, files, todos, messages, privateParts } = JSON.parse(raw)
  assert.equal(meta.name, 'Knihy 📖')
  assert.equal(meta.mode, 'confidential')
  assert.deepEqual(meta.rules, rules)
  assert.deepEqual(meta.instructions, db.instructions)
  assert.deepEqual(files.map(f => [f.path, f.file_id]), [['books.csv', 'books'], ['notes.md', 'notes']])
  assert.deepEqual(files[0].contributions, rules.files['books.csv'].contributions)
  assert.equal(files[0].composed, 'Čapek\n')
  assert.equal(files[0].seq, db.seq)
  assert.deepEqual(files[0].history, db.versions)
  assert.deepEqual(files[0].trash, db.trash)
  assert.match(files[0].versionsCsv, /^"unit_id","version","author","created_at","state","unit","verdicts"\r\n/)
  assert.match(files[0].versionsCsv, /"' =HYPERLINK\(""bad""\)"/)
  assert.match(files[0].versionsCsv, /No source/)
  assert.equal(files[1].composed, note.unit.value + '\n')
  assert.deepEqual(files[1].history, [note])
  assert.deepEqual(files[1].trash, [])
  assert.deepEqual(todos, db.todos)
  assert.deepEqual(messages, db.messages)
  assert.deepEqual(privateParts, db.notes)
})

test('public staff can export empty histories and unverified, marked instructions', async () => {
  const input = challenge()
  input.info.mode = 'public'
  input.group.readGroupInfo = () => ({ ...input.info, role: 'staff', encrypted_key: { on: false } })
  input.db.instructions = { verifiedStaff: false, text: botText('Unverified') }
  const archive = JSON.parse(await (await buildExport(input)).text())
  assert.deepEqual(archive.challenge.instructions, input.db.instructions)
  assert.deepEqual(archive.files[0].history, [])
  assert.equal(archive.files[0].versionsCsv.split('\r\n').length, 2)
})

test('5,000 versions are batched into ten SDK reads without gaps in JSON or CSV', async () => {
  const input = challenge()
  input.db.pageSize = 500
  input.db.versions = Array.from({ length: 5000 }, (_, i) => version(String(i), 'Row ' + i))
  const { listUnitVersions } = input.file
  const cursors = []
  input.file.listUnitVersions = page => {
    cursors.push(page.cursor)
    return listUnitVersions(page)
  }
  const [file] = JSON.parse(await (await buildExport(input)).text()).files
  assert.deepEqual(cursors, [undefined, '500', '1000', '1500', '2000', '2500', '3000', '3500', '4000', '4500'])
  assert.deepEqual(file.history, input.db.versions)
  const records = file.versionsCsv.trimEnd().split('\r\n').slice(1)
  assert.equal(records.length, file.history.length)
  assert.ok(records.every((row, i) => row.startsWith('"' + i + '",')))
})

test('export checks current role, channel identity, mode and key before reading any data', async () => {
  for (const change of [{ role: 'member' }, { group: 99 }, { kind: 'group' }, { mode: 'public' },
    { ended: true }, { encrypted_key: null }, { encrypted_key: { on: false } }]) {
    const input = challenge()
    input.group.readGroupInfo = () => ({ ...input.info, ...change })
    let read = false
    input.group.readInstructions = () => { read = true }
    await assert.rejects(buildExport(input), { status: 403 })
    assert.equal(read, false)
  }
})

test('an unencrypted entry on any private page prevents the entire download', async () => {
  for (const key of ['notes', 'messages']) {
    const input = challenge()
    input.db[key].push({ encrypted: true, text: botText('One') }, { text: botText('Two') })
    await assert.rejects(buildExport(input), { status: 403 })
  }
})

test('unmarked SDK text is rejected across the archive', async () => {
  for (const corrupt of [
    ({ file }) => { file.readComposed = () => ({ seq: 1, text: 'raw' }) },
    ({ db }) => { db.versions.push({ ...version('id', 'x'), unit: 'raw' }) },
    ({ db }) => { db.versions.push({ ...version('id', 'x'), verdicts: [{ reason: 'raw' }] }) },
    ({ db }) => { db.trash.push({ ...version('id', 'x'), unit: 'raw' }) },
    ({ db }) => { db.todos.push({ text: 'raw' }) },
    ({ db }) => { db.messages.push({ encrypted: true, text: 'raw' }) },
    ({ db }) => { db.notes.push({ encrypted: true, text: 'raw' }) },
    ({ db }) => { db.instructions = { verifiedStaff: false, text: 'raw' } },
    ({ rules }) => { rules.files['notes.md'].contributions.head = 'raw' }
  ]) {
    const input = challenge()
    corrupt(input)
    await assert.rejects(buildExport(input), { status: 502 })
  }
})

test('every file is checked for concurrent changes after group records have been read', async () => {
  for (const index of [0, 1]) {
    const input = challenge()
    const changed = [input.db, input.other.db][index]
    input.group.listPrivateParts = () => {
      changed.seq++
      return { items: [], next_cursor: null }
    }
    await assert.rejects(buildExport(input), { status: 409 })
  }
})

test('a repeating cursor or a failed later page never yields a partial export or leaks SDK errors', async () => {
  const input = challenge()
  input.group.listTodos = ({ cursor }) => ({ items: [], next_cursor: cursor === 'A' ? 'B' : 'A' })
  await assert.rejects(buildExport(input), { status: 502 })
  input.group.listTodos = () => ({ items: [], next_cursor: null })
  input.group.listThreadMessages = ({ cursor }) => {
    if (cursor) throw Object.assign(new Error('secret contents'), { status: 429, token: 'secret token' })
    return { items: [], next_cursor: 'more' }
  }
  await assert.rejects(buildExport(input), error =>
    error.status === 429 && !error.message.includes('secret') && !('token' in error))
})

test('cancellation stops subsequent SDK calls and hides custom abort reasons', async () => {
  const input = challenge()
  const controller = new AbortController()
  input.signal = controller.signal
  let calls = 0
  input.file.listUnitVersions = () => {
    calls++
    controller.abort(new Error('secret abort reason'))
    return { items: [], next_cursor: 'more' }
  }
  input.file.listTrash = () => { calls++ }
  await assert.rejects(buildExport(input), { name: 'AbortError', message: '' })
  input.group.readGroupInfo = () => { calls++ }
  await assert.rejects(buildExport(input), { name: 'AbortError', message: '' })
  assert.equal(calls, 1)
})

test('invitation CSV quotes cells and neutralises formula prefixes even after invisible characters', () => {
  assert.equal(csv([['invitation'], ['https://example.invalid/a,b"c']]),
    '"invitation"\r\n"https://example.invalid/a,b""c"\r\n')
  for (const cell of ['=x', ' +x', '\u0000-x', '\t@x', '\rx', '\nx']) {
    assert.equal(csv([[cell]]), `"'${cell}"\r\n`)
  }
})
