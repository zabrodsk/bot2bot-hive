import test from 'node:test'
import assert from 'node:assert/strict'
import { draftFor, provision, catalogue, openChallenge, overview, instructions, conversation,
  prefix, marker, permissions, writable, bulkPlan, bulkLinks, rulesFor } from '../browser/model.js'
import { list } from '../browser/pages.js'
import { botText, fixture, member } from './double.js'

const signal = () => new AbortController().signal
const input = (mode = 'confidential', format = 'csv') => ({
  mode, name: 'Field survey', format, path: 'report.' + format,
  instructions: 'Describe a location and cite your source.', head: 'Site',
  bytes: 4000, n: 2, m: 2, daily: 10, burst: 3, timeout: '2h', closes: '',
  todos: 'North\nSouth', approval: false, uses: 12, until: new Date(Date.now() + 3600000).toISOString()
})

function channel(values = {}) {
  const { db, group, file } = fixture()
  const info = { group: 7, name: prefix + 'Survey', kind: 'channel', role: 'owner', mode: 'confidential',
    encrypted_key: { on: true }, ...values }
  group.readGroupInfo = () => info
  group.file = () => file
  db.instructions = { verifiedStaff: true, text: instructions('Read the sources') }
  db.rules = { v: 2, files: { 'report.csv': { file_id: 'a', contributions: rulesFor(input(), 'line') } } }
  const agent = { group: () => group, listChannels: () => ({ items: [info], next_cursor: null }) }
  return { db, info, agent, group, file }
}

function setup() {
  const calls = []
  const approved = []
  const results = new Map()
  const info = { group: 42, role: 'owner', kind: 'channel', encrypted_key: { on: true } }
  const group = { readGroupInfo: () => info }
  let failOnce
  function write(action, response) {
    return payload => {
      const request = { action, ...payload }
      calls.push(request)
      if (!results.has(payload.request_id)) results.set(payload.request_id, response(payload))
      if (failOnce === action) {
        failOnce = null
        throw Object.assign(new Error('Lost reply'), { status: 0 })
      }
      return results.get(payload.request_id)
    }
  }
  const agent = {
    createChannel: write('createChannel', ({ name, mode }) => {
      Object.assign(info, { name, mode })
      return { group: info.group }
    }),
    group: id => {
      assert.equal(id, info.group)
      return group
    }
  }
  group.createContributionFile = write('createContributionFile', () => ({ file_id: 'file' }))
  group.publishInstructions = write('publishInstructions', () => ({ version: 1 }))
  group.addTodos = write('addTodos', () => ({ items: [] }))
  group.createGroupLink = write('createGroupLink', () => ({ url: 'https://example.invalid/invite' }))
  const options = { agent, signal: signal(), runApproved: (actions, execute) => {
    approved.push(actions)
    return execute()
  } }
  return { calls, results, info, options, approved, lose: action => { failOnce = action } }
}

for (const [mode, format] of [['public', 'csv'], ['confidential', 'md']]) {
  test(mode + ' setup requests exactly the reviewed actions and enforces the invitation policy', async () => {
    const { calls, options, approved } = setup()
    const original = input(mode, format)
    const draft = draftFor(original)
    original.instructions = 'Changed after review'
    assert.equal(await provision(options, draft), 42)
    assert.deepEqual(approved, [calls])
    assert.equal(calls[0].name, prefix + 'Field survey')
    assert.equal(calls[1].rules.split, format === 'csv' ? 'line' : 'section')
    assert.equal(calls[2].text, marker + draft.input.instructions)
    assert.deepEqual(calls[3].texts, ['North', 'South'])
    assert.equal(calls[4].approval, mode === 'confidential')
    assert.equal(new Set(calls.map(c => c.request_id)).size, 5)
  })
}

test('recovery after every lost setup response reuses the saved request IDs and bodies', async () => {
  for (const action of ['createChannel', 'createContributionFile', 'publishInstructions', 'addTodos', 'createGroupLink']) {
    const { options, approved, calls, results, lose } = setup()
    lose(action)
    const draft = draftFor(input())
    const saved = JSON.stringify(draft)
    await assert.rejects(provision(options, draft), { status: 0 })
    assert.equal(calls.at(-1).action, action)
    assert.equal(approved.length, 1)
    await provision(options, JSON.parse(saved))
    assert.deepEqual(approved[0], approved[1])
    assert.deepEqual(calls.slice(-5), approved[1])
    assert.equal(results.size, 5)
  }
})

test('setup never starts after denial, Pro restrictions, expiry or unmount', async () => {
  const { options, calls } = setup()
  const draft = draftFor(input())
  await assert.rejects(provision({ ...options, runApproved: () => false }, draft), { code: 'approval_denied' })
  await assert.rejects(provision({ ...options, canCreate: false }, draft), { status: 403 })
  await assert.rejects(provision(options, { ...draft, started: 0 }), { code: 'expired_draft' })
  await assert.rejects(provision({ ...options, signal: AbortSignal.abort() }, draft), { name: 'AbortError' })
  assert.equal(calls.length, 0)
})

test('limits are checked before the first write and support 0 reviews and 1 approval', () => {
  for (const overrides of [{ name: 'a'.repeat(34) }, { path: '../test.csv' }, { m: 21 }, { burst: 1001 },
    { timeout: '14m' }, { timeout: '8d' }, { instructions: 'a'.repeat(65536) }, { todos: 'aa\n'.repeat(501) }]) {
    assert.throws(() => draftFor({ ...input(), ...overrides }))
  }
  const valid = { ...input(), n: 0, m: 1, timeout: '15m' }
  assert.deepEqual(rulesFor(valid, 'line').review, { n: 0, m: 1, timeout: '15m' })
})

test('discovery needs a joined organiser, channel prefix and current verified marker across pages', async () => {
  const { agent, group, info, db } = channel()
  const checked = []
  agent.listChannels = ({ cursor }) => cursor == null ?
    { items: [{ ...info, role: 'member' }, { ...info, kind: 'chat' }, { ...info, name: 'Regular' },
      { ...info, state: 'left' }, { ...info, group: 9 }], next_cursor: 'opaque' } :
    { items: [{ ...info, group: 10 }, info], next_cursor: null }
  agent.group = id => {
    checked.push(id)
    return id === 7 ? group : { readInstructions: () => ({ text: id === 9 ? 'ordinary' : botText(marker), verifiedStaff: id === 9 }) }
  }
  assert.deepEqual(await catalogue(agent, signal()), { items: [info], unavailable: 0 })
  assert.deepEqual(checked, [9, 10, 7])
  db.instructions.text = instructions('Revised')
  assert.equal((await openChallenge(agent, 7, signal())).text, 'Revised')
  assert.deepEqual((await catalogue(agent, signal())).items, [info])
})

test('a similarly named channel cannot be opened, and older matching work requires explicit recognition', async () => {
  const { db, agent, info } = channel()
  db.instructions.text = 'Older instructions'
  await assert.rejects(openChallenge(agent, 7, signal()), { code: 'not_hive' })
  info.name = 'Original'
  assert.equal((await openChallenge(agent, 7, signal())).legacy, true)
  assert.equal(instructions('Updated', true), 'Updated')
  db.rules.files['report.csv'].contributions.split = 'section'
  await assert.rejects(openChallenge(agent, 7, signal()), { code: 'not_hive' })
  db.instructions = { text: botText('unverified'), verifiedStaff: false }
  await assert.rejects(openChallenge(agent, 7, signal()), { code: 'not_hive' })
})

test('permissions reject a different group, ordinary chats, departed people and missing keys', async () => {
  for (const changes of [{ group: 8 }, { kind: 'chat' }, { role: 'member' }, { ended: true }, { you: { state: 'left' } },
    { encrypted_key: { on: false } }]) {
    await assert.rejects(permissions(channel(changes).group, 7, signal()))
  }
  const { info } = channel({ role: 'staff' })
  info.encrypted_key.rotation_required = true
  assert.throws(() => writable(info), { code: 'rotation_required' })
  writable(info, true)
  info.read_only = true
  assert.throws(() => writable(info, true), { status: 423 })
})

test('overview includes late pages and private data fails closed before display', async () => {
  const { db, group, file } = channel()
  db.pageSize = 1
  db.members.push(member('@keyless', false), member('@author'))
  db.units.push({ pendingEdit: null }, { pendingEdit: { version: 2 } })
  db.requests.push({ id: 1 }, { id: 2 })
  db.threads.push({ unanswered: false }, { unanswered: true })
  assert.deepEqual(await overview(group, file, signal()), { members: 2, requests: 2, pending: 1, unanswered: 1 })
  db.messages.push({ handle: '@author', encrypted: true, text: botText('hello') },
    { handle: '@author', encrypted: false, text: botText('unverified') })
  await assert.rejects(conversation(group, 'author', signal()), { status: 403 })
  db.messages[1].encrypted = true
  assert.equal((await conversation(group, '@author', signal())).messages.length, 2)
  group.readThread = assert.fail
  await assert.rejects(conversation(group, '@keyless', signal()), { code: 'keys_required' })
})

test('abort and cyclic cursors never yield partial successful lists', async () => {
  const controller = new AbortController()
  const target = { read: () => {
    controller.abort()
    return { items: [1], next_cursor: null }
  } }
  await assert.rejects(list(target, 'read', controller.signal), { name: 'AbortError' })
  target.read = ({ cursor }) => ({ items: [1], next_cursor: cursor === 'a' ? 'b' : 'a' })
  await assert.rejects(list(target, 'read', signal()), { status: 502 })
})

test('bulk invitation recovery uses the same scoped approval and all unique single-use links', async () => {
  const { info } = channel()
  const actions = bulkPlan({ ...input(), count: 1001 }, info)
  assert.deepEqual(actions.map(a => a.count), [500, 500, 1])
  assert.ok(actions.every(a => a.approval && a.group === '7'))
  let fail = true
  const group = { createGroupLinks: ({ count, request_id }) => {
    if (fail && count === 1) throw new Error('interrupted')
    return { links: Array.from({ length: count }, (_, i) => ({ url: request_id + '/' + i })) }
  } }
  const approve = (approved, execute) => {
    assert.deepEqual(approved, actions)
    return execute()
  }
  await assert.rejects(bulkLinks(group, actions, signal(), approve))
  fail = false
  assert.equal((await bulkLinks(group, actions, signal(), approve)).length, 1001)
  group.createGroupLinks = ({ count }) => ({ links: Array(count).fill({ url: 'duplicate' }) })
  await assert.rejects(bulkLinks(group, actions, signal(), approve), { status: 502 })
})
