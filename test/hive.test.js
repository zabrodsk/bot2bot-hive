import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, symlink, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHive, templates } from '../src/index.js'
import { fixture, member, version, botText } from './double.js'

const base = { name: 'Field survey', format: 'csv', mode: 'public' }
const read = async (dir, path) => JSON.parse(await readFile(join(dir, path), 'utf8'))
const relay = 'http://127.0.0.1:1'

async function local(t, input = {}) {
  const root = await mkdtemp(join(tmpdir(), 'hive-test-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const fake = fixture()
  const hive = createHive({ root, connectAgent: fake.connectAgent, relay })
  const run = (action, data) => hive.run('survey', action, data)
  if (input) await run('create', { ...base, ...input })
  return { ...fake, run, hive, root }
}

test('a legacy SDK without channel methods stops before any connection', async t => {
  const { root } = await local(t, null)
  for (const missing of [['createChannel', 'group'], ['createChannel'], ['group']]) {
    const legacy = { connectionHealth: assert.fail, createChannel: assert.fail, group: assert.fail }
    for (const method of missing) delete legacy[method]
    const hive = createHive({ root, relay, connectAgent: () => legacy })
    await assert.rejects(hive.run('old', 'open'), {
      status: 501,
      message: new RegExp(`Update @bot2bot/sdk.*0\\.3\\.x.*${missing[0]}`)
    })
  }
})

test('the organiser connects only on request, and only in its own home', async t => {
  const { hive, root, calls, db, health, run } = await local(t, null)
  health.enrolled = false
  assert.deepEqual(await run('open'), { connect: true })
  assert.equal(calls.length, 1)
  assert.equal((await run('connect')).connect, true)
  assert.equal(calls.at(-1).relay, relay)
  assert.equal(db.home, join(root, 'survey'))
  await hive.run('second', 'open')
  assert.equal(db.home, join(root, 'second'))
  assert.deepEqual(await hive.list(), ['second', 'survey'])
  assert.equal(db.approve({ action: 'join', relay, provider: 'other' }), false)
  health.enrolled = true
  health.encrypted = false
  await assert.rejects(run('create', base), /encryption keys/)
})

test('invalid inputs never start a channel or follow a symlink', async t => {
  const { root, hive, calls, run } = await local(t, null)
  await symlink(root, join(root, 'alias'))
  for (const id of ['alias', '..', 'a/b', '', '/tmp', 'ABC']) await assert.rejects(hive.run(id, 'open'))
  for (const bad of [{ mode: 'private' }, { path: '../hack.csv' }, { head: 'a\nb' }, { daily: 0 }, { closes: 'invalid' },
    { m: -1 }, { until: '2000-01-01' }, { instructions: 'á'.repeat(32769) }]) {
    await assert.rejects(run('create', { ...base, ...bad }))
  }
  assert.ok(calls.every(c => c.action === 'connectionHealth'))
})

for (const [mode, format] of [['public', 'csv'], ['confidential', 'md']]) {
  test(mode + ' setup, invitations, access and Todo board', async t => {
    const { run, db, calls } = await local(t, { mode, format, todos: ' one\n\n two ' })
    const template = templates[format]
    const rule = db.rules.files[template.path].contributions
    assert.deepEqual(rule.review, { n: 2, m: 2, timeout: '2h' })
    assert.equal(rule.head, template.head)
    assert.equal(rule.split, format === 'csv' ? 'line' : 'section')
    assert.equal(db.instructions.text, template.instructions)
    assert.equal(db.links[0].approval, mode === 'confidential')
    const writes = calls.filter(c => c.request_id)
    assert.equal(new Set(writes.map(w => w.request_id)).size, 5)
    assert.equal((await stat(db.home)).mode & 0o777, 0o700)
    assert.equal((await stat(join(db.home, 'hive.json'))).mode & 0o777, 0o600)
    assert.equal((await read(db.home, 'hive.json')).draft, undefined)
    await assert.rejects(run('create', base), /in use/)
    await run('addTodos', { todos: 'three' })
    assert.deepEqual((await run('todos')).items.map(t => t.text.value), ['one', 'two', 'three'])
    await run('invite', { approval: false, uses: 3 })
    assert.equal(db.links[1].approval, mode === 'confidential')
    const batch = await run('bulk', { count: 4 })
    assert.equal(batch.csv.trim().split('\n').length, 5)
    assert.ok(db.links.slice(2).every(l => l.uses === 1 && l.approval === (mode === 'confidential')))
    await run('revoke', { id: 'L1' })
    assert.equal((await run('links')).items[0].revoked, true)
    db.requests.push({ ...member('@one'), id: '1' }, { ...member('@two', false), id: '2' })
    assert.equal((await run('now')).requests, 2)
    if (mode === 'confidential') await assert.rejects(run('approve', { id: '2' }), /keys/)
    await run('decline', { id: '2' })
    await run('approve', { id: '1' })
    assert.equal((await run('now')).joined, 1)
    await run('remove', { handle: '@one' })
    assert.deepEqual(db.groupKeys, mode === 'confidential' ? ['share:@one', 'rotate'] : [])
    assert.equal((await run('now')).joined, 0)
    await run('publish', { instructions: 'x'.repeat(40000) })
    await run('rules', { daily: 20, head: '', m: 4, closes: '2020-01-01T10:00Z' })
    await run('broadcast', { text: 'Read the new note.' })
    assert.equal((await run('settings')).rules.review.m, 4)
    assert.equal((await run('settings')).instructions.text.length, 40000)
    assert.equal((await run('now')).closed, true)
    assert.deepEqual(db.broadcasts, ['Read the new note.'])
  })
}

test('setup persists the exact intent before a lost reply and resumes only on request', async t => {
  const { agent, run, db, calls, group } = await local(t, null)
  const create = agent.createChannel
  agent.createChannel = async input => {
    const state = await read(db.home, 'hive.json')
    assert.equal(state.ids.channel, input.request_id)
    assert.equal(state.name, input.name)
    throw new Error('offline')
  }
  await assert.rejects(run('create', base), /offline/)
  assert.equal((await run('open')).resume, true)
  agent.createChannel = create
  const publish = group.publishInstructions
  group.publishInstructions = () => { throw Object.assign(new Error('waiting'), { status: 403 }) }
  await assert.rejects(run('resume'), { status: 403 })
  assert.equal((await read(db.home, 'hive.json')).group, 17)
  group.publishInstructions = publish
  await run('resume')
  const channels = calls.filter(c => c.action === 'createChannel')
  assert.deepEqual(channels[0], channels[1])
  assert.equal(channels.length, 2)
  assert.equal(calls.filter(c => c.action === 'createContributionFile').length, 1)
  assert.equal(db.links.length, 1)
  await assert.rejects(run('resume'))
})

test('stale requests cannot recreate a channel', async t => {
  const { agent, run, db, calls } = await local(t, null)
  agent.createChannel = () => { throw new Error('offline') }
  await assert.rejects(run('create', base))
  const state = await read(db.home, 'hive.json')
  state.started = 1
  await writeFile(join(db.home, 'hive.json'), JSON.stringify(state))
  await assert.rejects(run('resume'), /seven days/)
  assert.equal(calls.filter(c => c.action === 'createChannel').length, 1)
})

test('keyless members, unauthorised devices and unencrypted responses fail closed', async t => {
  const { db, calls, run, group, health } = await local(t)
  const peer = member('@rain', false)
  db.members.push(peer)
  const input = { handle: peer.handle, text: 'Private question' }
  for (const method of ['thread', 'message']) await assert.rejects(run(method, input), /No keys yet/)
  assert.ok(!calls.some(c => ['readPrivatePart', 'readThread', 'sendThreadMessage'].includes(c.action)))
  peer.encrypted = true
  await run('message', input)
  db.notes.push({ handle: peer.handle, text: botText('Personal note'), encrypted: true })
  assert.equal((await run('thread', input)).items[0].text.value, input.text)
  await assert.rejects(run('thread', { handle: '@other' }), /no longer/)
  db.messages[0].encrypted = false
  await assert.rejects(run('thread', input), /Encryption/)
  await assert.rejects(run('export', { readable: true }), /Encryption/)
  assert.ok(!(await readdir(db.home)).some(x => x.includes('export')))
  db.messages[0].encrypted = true
  db.notes[0].encrypted = false
  await assert.rejects(run('thread', input), /Encryption/)
  group.sendThreadMessage = () => ({ encrypted: false })
  await assert.rejects(run('message', input), /Encryption/)
  db.members[0].role = 'member'
  await assert.rejects(run('export', { readable: true }), /organiser access/)
  await assert.rejects(run('message', input), /organiser access/)
  health.handle = '@other'
  await assert.rejects(run('now'), /different organiser/)
})

test('no confidential setup or publication before the group key is active', async t => {
  const { group, calls, run } = await local(t, null)
  const info = group.readGroupInfo
  group.readGroupInfo = () => ({ ...info(), encrypted_key: { on: false } })
  await assert.rejects(run('create', { ...base, mode: 'confidential' }), /active encryption/)
  assert.equal(calls.filter(c => c.request_id).length, 1)
})

test('accepted content survives a rejected edit and independent verdicts survive export', async t => {
  const { run, db, calls } = await local(t, { closes: '2020-01-01T10:00Z' })
  const accepted = version('row', 'a,b,c')
  const pendingEdit = version('row', '=formula', 2, 'pending')
  accepted.verdicts.push({ version: 1, verdict: 'accept', reviewer: '@delta', reason: botText('Verified') })
  db.units.push({ unit_id: 'row', accepted, pendingEdit })
  db.versions.push(accepted, pendingEdit)
  db.notes.push({ handle: '@x', text: botText('Private'), encrypted: true })
  db.messages.push({ handle: '@x', from: '@x', text: botText('Question'), encrypted: true })
  db.threads.push({ handle: '@x', unanswered: true })
  assert.equal((await run('now')).decisions, 1)
  assert.equal((await run('now')).unanswered, 1)
  assert.equal((await run('waiting')).items[0].pendingEdit.verdicts.length, 0)
  assert.equal((await run('composed')).text.value, 'a,b,c\n')
  const decision = { unit_id: 'row', version: 2, verdict: 'reject', reason: 'Unsupported' }
  await assert.rejects(run('decide', { ...decision, version: 1 }), { status: 409 })
  assert.equal(calls.filter(c => c.action === 'decideUnit').length, 1)
  await run('decide', decision)
  assert.equal((await run('file')).items[0].accepted.version, 1)
  assert.equal((await run('composed')).text.value, 'a,b,c\n')
  assert.equal((await run('trash')).items[0].version, 2)
  assert.equal((await run('history', decision)).items.length, 2)
  await assert.rejects(run('end', { confirm: base.name }), /Export first/)
  await assert.rejects(run('export'), /Acknowledge/)
  const { path } = await run('export', { readable: true })
  assert.equal((await stat(path)).mode & 0o777, 0o700)
  assert.equal((await stat(join(path, 'messages.json'))).mode & 0o777, 0o600)
  assert.equal(await readFile(join(path, 'built/finds.csv'), 'utf8'), 'a,b,c\n')
  assert.match(await readFile(join(path, 'versions.csv'), 'utf8'), /'=formula/)
  assert.equal((await read(path, 'private-parts.json'))[0].text.value, 'Private')
  assert.equal((await read(path, 'messages.json'))[0].text.value, 'Question')
  assert.deepEqual((await read(path, 'history.json')).map(v => v.verdicts[0].version), [1, 2])
  assert.equal((await read(path, 'trash.json'))[0].unit.value, '=formula')
  await run('restore', decision)
  await run('discard', decision)
  assert.equal(db.trash.length, 1)
  await assert.rejects(run('end', { confirm: 'wrong' }))
  await run('end', { confirm: base.name })
  assert.equal(db.ended, true)
  assert.equal((await run('open')).ended, true)
  await assert.rejects(run('broadcast', { text: 'x' }), { status: 423 })
})

test('SDK methods, cursor progression and snapshot consistency are checked', async t => {
  const { run, group, file, db } = await local(t)
  group.listThreads = () => ({ items: [], next_cursor: 'loop' })
  await assert.rejects(run('now'), /incomplete page/)
  delete group.addTodos
  await assert.rejects(run('addTodos', { todos: 'one' }), /Update @bot2bot/)
  const composed = file.readComposed
  file.readComposed = () => ({ ...composed(), seq: ++db.seq })
  await assert.rejects(run('export', { readable: true }), /changed during export/)
  assert.equal((await run('open')).lastExport, undefined)
  assert.equal((await readdir(db.home)).some(x => x.includes('export')), false)
})

test('simultaneous setup cannot allocate two channels', async t => {
  const { run, calls } = await local(t, null)
  const results = await Promise.allSettled([run('create', base), run('create', base)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(calls.filter(c => c.action === 'createChannel').length, 1)
})

for (const mode of ['public', 'confidential']) {
  test(mode + ' organiser reads and exports 5,000 synthetic participants with versioned reviews', async t => {
    const { db, calls, run } = await local(t, { mode, format: mode === 'public' ? 'csv' : 'md' })
    const owners = i => i % 300
    for (let i = 0; i < 5000; i++) {
      const id = String(i)
      const author = '@field-' + id
      if (i % 20 !== 0) db.members.push(member(author))
      const rejected = i % 10 === 0
      const edited = i % 20 === 1
      const first = version(id, rejected ? 'wrong' : 'entry ' + id, 1, rejected ? 'rejected' : 'accepted')
      const row = { unit_id: id, accepted: rejected ? null : first, pendingEdit: null }
      db.units.push(row)
      db.versions.push(first)
      if (rejected) db.trash.push(first)
      if (edited) {
        const edit = version(id, 'bad edit', 2, 'rejected')
        db.versions.push(edit)
        db.trash.push(edit)
      }
      for (const v of db.versions.slice(edited ? -2 : -1)) {
        for (const offset of [1, 2]) {
          const reviewer = (i + offset) % 5000
          assert.notEqual(owners(reviewer), owners(i))
          v.verdicts.push({ version: v.version, reviewer: '@field-' + reviewer,
            verdict: v.state === 'rejected' ? 'reject' : 'accept', reason: botText('Review of version ' + v.version) })
        }
      }
    }
    for (let i = 0; i < 2; i++) db.members.push({ ...member('@staff' + i), role: 'staff' })
    db.requests = Array.from({ length: 250 }, (_, i) => ({ id: 'r' + i, ...member('@new-' + i) }))
    db.threads = db.members.slice(1, 305).map(({ handle }) => ({ handle, unanswered: true }))
    db.messages = db.threads.map(({ handle }) => ({ handle, encrypted: true, text: botText('question') }))
    await run('broadcast', { text: 'Closing soon.' })
    await run('addTodos', { todos: 'East\nWest' })
    const summary = await run('now')
    assert.deepEqual([summary.joined, summary.requests, summary.unanswered, summary.pending], [4750, 250, 304, 0])
    const snapshot = await run('composed')
    assert.doesNotMatch(snapshot.text.value, /bad edit|wrong/)
    assert.equal(snapshot.text.value.trim().split('\n').length, 4500)
    const result = await run('export', { readable: true })
    assert.equal(result.versions, 5250)
    assert.equal((await read(result.path, 'trash.json')).length, 750)
    assert.equal((await read(result.path, 'messages.json')).length, 304)
    const history = await read(result.path, 'history.json')
    assert.ok(history.every(v => v.verdicts.length === 2 && v.verdicts.every(r => r.version === v.version)))
    assert.equal(calls.filter(c => c.action === 'unitHistory').length, 0)
    assert.equal(calls.filter(c => c.action === 'listUnitVersions').length, 11)
  })
}

test('5,000 confidential invitations use recoverable batches of at most 500', async t => {
  const { group, run, db, calls } = await local(t, { mode: 'confidential' })
  const results = new Map()
  const create = group.createGroupLinks
  let interrupted = false
  group.createGroupLinks = input => {
    assert.ok(input.count <= 500 && input.approval)
    if (!results.has(input.request_id)) results.set(input.request_id, create(input))
    if (results.size === 3 && !interrupted) {
      interrupted = true
      throw new Error('lost response')
    }
    return results.get(input.request_id)
  }
  await assert.rejects(run('bulk', { count: 5000 }), /lost response/)
  assert.equal((await run('links')).unfinished, 5000)
  await assert.rejects(run('bulk', { count: 5000 }), /unfinished/)
  const csv = (await run('resumeBulk')).csv
  assert.equal(new Set(csv.trim().split('\r\n')).size, 5001)
  assert.equal(db.links.length, 5001)
  assert.equal(results.size, 10)
  const batches = calls.filter(c => c.action === 'createGroupLinks')
  assert.deepEqual(batches.slice(0, 3), batches.slice(3, 6))
  assert.equal((await run('links')).unfinished, undefined)
  assert.doesNotMatch(await readFile(join(db.home, 'hive.json'), 'utf8'), /example.invalid/)
})

test('pending key rotation blocks shared writes and a negative SDK receipt cannot signal success', async t => {
  const { group, run, calls } = await local(t, { mode: 'confidential' })
  const info = group.readGroupInfo
  let required = true
  group.readGroupInfo = () => ({ ...info(), encrypted_key: { on: true, rotation_required: required } })
  group.rotateGroupKey = () => { required = false; return { ok: true, key_no: 2 } }
  assert.ok((await run('now')).rotation)
  await assert.rejects(run('broadcast', { text: 'wait' }), /Rotate/)
  await assert.rejects(run('bulk', { count: 10 }), /Rotate/)
  assert.equal(calls.filter(c => c.action === 'broadcast').length, 0)
  assert.equal((await run('rotate')).key_no, 2)
  await run('broadcast', { text: 'ready' })
  group.removeMember = () => ({ ok: false })
  await assert.rejects(run('remove', { handle: '@member' }), /did not confirm/)
})

test('rules updates preserve other files and strip read-only SDK metadata', async t => {
  const { db, run } = await local(t)
  db.rules.files['other.md'] = { file_id: 'other', contributions: { head: '# Other', split: 'section' } }
  await run('rules', { head: 'a,b', n: 1, m: 1 })
  assert.deepEqual(db.rules.files['other.md'], { contributions: { head: '# Other', split: 'section' } })
  assert.equal(db.rules.files['finds.csv'].contributions.head, 'a,b')
})

test('a staff decision accepts exactly the selected pending version', async t => {
  const { db, run } = await local(t)
  db.units.push({ unit_id: 'pending', accepted: null, pendingEdit: version('pending', 'opaque text', 1, 'pending') })
  await run('decide', { unit_id: 'pending', version: 1, verdict: 'accept', reason: 'Reviewed' })
  assert.equal((await run('composed')).text.value, 'opaque text\n')
  assert.equal((await run('now')).pending, 0)
})
