import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createHive } from '@bot2bot/hive'
import { connectAgent } from '@bot2bot/sdk'

async function* entries(run, action) {
  const seen = new Set()
  let cursor = null
  do {
    const page = await run(action, { cursor })
    yield* page.items
    cursor = page.next_cursor
    assert.ok(!seen.has(cursor))
    seen.add(cursor)
  } while (cursor !== null)
}

function ref(version) {
  return JSON.stringify([version.unit_id, version.version])
}

// Work only with data returned by Hive or written by Hive's local export.
async function inspect({ run, home, mode, path, expected, joined, manual, board, step }) {
  const versions = expected.versions
  step('overview')
  const now = await run('now')
  assert.equal(now.joined, joined)
  assert.equal(now.pending, versions.pending)
  step('file pages')
  const accepted = new Map()
  const removed = new Set(manual)
  const pending = new Set()
  for await (const row of entries(run, 'file')) {
    if (row.trashed) {
      assert.ok(removed.has(row.unit_id))
      continue
    }
    if (row.accepted) {
      assert.ok(!removed.has(row.unit_id))
      assert.equal(row.accepted.state, 'accepted')
      assert.equal(row.accepted.unit.kind, 'untrusted')
      assert.ok(!accepted.has(row.unit_id))
      accepted.set(row.unit_id, row.accepted)
    }
    if (row.pendingEdit) {
      assert.equal(row.pendingEdit.state, 'pending')
      assert.ok(!pending.has(ref(row.pendingEdit)))
      pending.add(ref(row.pendingEdit))
    }
  }
  assert.equal(accepted.size, expected.rows)
  assert.equal(pending.size, now.pending)
  step('trash pages')
  const rejected = new Set()
  const discarded = new Map()
  for await (const version of entries(run, 'trash')) {
    if (version.state === 'accepted') {
      // Staff can hide an accepted unit without changing its review state.
      assert.ok(!discarded.has(version.unit_id))
      discarded.set(version.unit_id, version)
    } else {
      assert.equal(version.state, 'rejected')
      assert.ok(!rejected.has(ref(version)))
      rejected.add(ref(version))
    }
  }
  assert.deepEqual(new Set(discarded.keys()), removed)
  assert.equal(rejected.size, versions.rejected)
  assert.equal(rejected.size, expected.trash_list.rejected)
  assert.equal(discarded.size, expected.trash_list.trashed)
  assert.equal(rejected.size + discarded.size, expected.trash_list.total)
  step('composed file')
  const snapshot = await run('composed')
  assert.equal(snapshot.text.kind, 'untrusted')
  assert.equal(snapshot.text.value, expected.text)
  step('local export')
  const result = await run('export', { readable: true })
  assert.equal(dirname(result.path), home)
  assert.equal(result.versions, versions.total)
  const read = name => readFile(join(result.path, name), 'utf8')
  const json = async name => JSON.parse(await read(name + '.json'))
  step('exported snapshot')
  const challenge = await json('challenge')
  assert.equal(challenge.mode, mode)
  assert.equal(challenge.path, path)
  assert.equal(challenge.rules.files[path].file_id, expected.file_id)
  assert.equal(challenge.seq, snapshot.seq)
  assert.equal(await read(join('built', path)), snapshot.text.value)
  const todos = await json('todos')
  assert.equal(todos.length, board.total)
  assert.equal(todos.filter(todo => todo.state === 'done').length, board.done)
  step('exported history and verdicts')
  const history = await json('history')
  assert.equal(history.length, result.versions)
  const csv = await read('versions.csv')
  assert.ok(csv.startsWith('"unit_id","version","author","created_at","state","unit","verdicts"\r\n'))
  // Only count newlines outside quoted cells, including in Markdown exports.
  let quoted = false
  let records = 0
  for (const char of csv) {
    if (char === '"') quoted = !quoted
    if (char === '\n' && !quoted) records++
  }
  assert.ok(!quoted && records === history.length + 1)
  const seen = new Set()
  const exportedAccepted = new Set()
  const exportedPending = new Set()
  const exportedTrash = new Set()
  let edited = 0
  let superseded = 0
  for (const v of history) {
    const key = ref(v)
    assert.ok(!seen.has(key))
    seen.add(key)
    assert.ok(v.author && v.created_at)
    assert.equal(v.unit.kind, 'untrusted')
    for (const vote of v.verdicts) assert.equal(vote.version, v.version)
    const current = accepted.get(v.unit_id) ?? discarded.get(v.unit_id)
    if (v.state === 'superseded') superseded++
    if (v.state === 'accepted') {
      assert.equal(current.version, v.version)
      assert.deepEqual(current.unit, v.unit)
      exportedAccepted.add(key)
    }
    if (v.state === 'pending') exportedPending.add(key)
    if (v.state === 'rejected') {
      exportedTrash.add(key)
      if (current) {
        assert.ok(v.version > current.version)
        edited++
      }
    }
  }
  assert.equal(superseded, versions.superseded)
  assert.equal(exportedAccepted.size, versions.accepted)
  assert.deepEqual(exportedAccepted, new Set([...accepted.values(), ...discarded.values()].map(ref)))
  assert.deepEqual(exportedPending, pending)
  assert.deepEqual(exportedTrash, rejected)
  assert.equal(edited, versions.rejected_edits)
  step('exported trash')
  const trash = await json('trash')
  assert.equal(trash.length, expected.trash_list.total)
  assert.deepEqual(new Set(trash.filter(v => v.state === 'rejected').map(ref)), rejected)
  assert.deepEqual(new Set(trash.filter(v => v.state === 'accepted').map(ref)), new Set(Array.from(discarded.values(), ref)))
  return { joined: now.joined, accepted: accepted.size, pending: pending.size, rejected: rejected.size,
    versions: history.length, rejectedEdits: edited, discarded: discarded.size }
}

const normal = handle => handle.replace(/^@/, '')

// The load generator needs two staff members and a second file. These writes
// use the public SDK directly, each with a single exact approval.
function staffSetup(home, group) {
  let expected
  const agent = connectAgent({ home, approve(action) {
    if (!expected || !isDeepStrictEqual(expected, action)) return false
    expected = undefined
    return true
  } })
  const channel = agent.group(group)
  async function write(action, input) {
    const request = { ...input, request_id: randomUUID() }
    expected = { action, group: String(group), ...request }
    try { return await channel[action](request) }
    finally { expected = undefined }
  }
  return { channel, write }
}

export async function exercise({ mode, home, relay, handle, populate, step }) {
  const hive = createHive({ root: dirname(home), relay })
  const run = (action, input) => hive.run(basename(home), action, input)
  const statePath = join(home, 'hive.json')
  step('open organiser')
  const host = await run('open')
  assert.equal(normal(host.handle), normal(handle))
  assert.ok(!host.ready && !host.resume)
  step('create challenge')
  await run('create', {
    name: 'Local field guide', mode, format: 'csv', path: 'finds.csv', head: 'name,city,url',
    daily: 20, burst: 5, n: 2, m: 2, bytes: 4000, hours: 2,
    instructions: 'Submit a sourced find or a short local tip. Check the evidence and reject unsupported edits.'
  })
  const state = JSON.parse(await readFile(statePath, 'utf8'))
  const { group } = state
  const { channel, write } = staffSetup(home, group)
  step('create Markdown file')
  const md = await write('createContributionFile', {
    path: 'tips.md', rules: { split: 'section', review: { n: 2, m: 2, timeout: '2h' },
      per_bot_per_day: 20, per_bot_per_10min: 5, unit_max_bytes: 4000 }
  })
  const files = { csv: state.file_id, md: md.file_id }
  const rules = await channel.readRules()
  assert.equal(rules.files['finds.csv'].file_id, files.csv)
  assert.equal(rules.files['tips.md'].file_id, files.md)
  step('create load invitation')
  const { url } = await write('createGroupLink', { approval: mode === 'confidential' })
  assert.equal(new URL(url).origin, relay)
  const staff = new Set()
  async function admit({ handles }) {
    step('admit staff')
    assert.equal(staff.size, 0)
    assert.equal(new Set(handles.map(normal)).size, 2)
    for (const handle of handles) {
      const match = member => normal(member.handle) === normal(handle)
      const pending = (await run('requests')).items.find(match)
      if (pending) await run('approve', { id: pending.id })
      const member = (await run('members')).items.find(match)
      assert.ok(member?.encrypted && member.role === 'member')
      await write('addStaff', { handle: member.handle })
      staff.add(normal(member.handle))
    }
    step('populate channel')
  }
  step('populate channel')
  const agg = await populate({ group, link: url, files, admit })
  step('verify simulator channel mode')
  assert.equal(agg.mode, mode)
  step('verify simulator channel ID')
  assert.equal(String(agg.group), String(group))
  step('verify admitted staff count')
  assert.equal(staff.size, 2)
  step('verify simulator staff roster')
  assert.deepEqual(staff, new Set(agg.staff.map(normal)))
  step('verify simulator checks present')
  assert.ok(agg.checks.length && agg.checks.every((check, index) => {
    step('verify simulator check ' + (index + 1))
    return check.ok === true
  }))
  step('read channel permissions')
  const info = await channel.readGroupInfo()
  step('verify organiser role')
  assert.equal(info.role, 'owner')
  step('verify SDK channel mode')
  assert.equal(info.mode, mode)
  step('verify channel encryption')
  assert.equal(info.encrypted_key.on, mode === 'confidential')
  if (mode === 'confidential') {
    step('verify channel key number')
    assert.equal(info.encrypted_key.key_no, agg.key_no)
  }
  step('read member pages')
  let joined = 0
  for await (const member of entries(run, 'members')) {
    if (member.role === 'member') joined++
    if (member.role === 'staff') {
      step('verify listed staff membership')
      assert.ok(staff.delete(normal(member.handle)))
      step('read member pages')
    }
  }
  step('verify all staff listed')
  assert.equal(staff.size, 0)
  step('verify total member count')
  assert.equal(joined + 3, agg.members)
  step('verify to-dos')
  let todos = 0
  let done = 0
  for await (const todo of entries(run, 'todos')) {
    todos++
    if (todo.state === 'done') done++
  }
  assert.equal(todos, agg.todos.total)
  assert.equal(done, agg.todos.done)
  const results = {}
  // Hive keeps one selected file per workspace. Select each real SDK file
  // in the disposable workspace without copying credentials or changing the API.
  try {
    for (const [path, file_id] of [['finds.csv', files.csv], ['tips.md', files.md]]) {
      step('select ' + path)
      assert.equal(agg.files[path].file_id, file_id)
      if (file_id !== state.file_id) {
        await writeFile(statePath, JSON.stringify({ ...state, path, file_id }), { mode: 0o600 })
      }
      results[path] = await inspect({ run, home, mode, path, joined, expected: agg.files[path],
        manual: agg.trash[path], board: agg.todos, step: phase => step(path + ' / ' + phase) })
    }
  } finally { await writeFile(statePath, JSON.stringify(state), { mode: 0o600 }) }
  return { joined, todos, done, files: results, checks: agg.checks.length }
}
