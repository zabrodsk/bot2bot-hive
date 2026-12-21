import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { connectAgent as connect } from '@bot2bot/sdk'
import { check, choice, invitation, number, rules, setup, string, todos, HiveError } from './input.js'
import { all, data, encrypted, page, pages, requireMethod, session } from './sdk.js'
import { directory, list, withWorkspace } from './storage.js'
import { csv, exportChallenge } from './export.js'

export { participant, requestJoin } from './participant.js'
export { templates } from '../web/templates.js'
export { startServer } from './server.js'

export function createHive({ root = join(homedir(), '.b2b-hive'), relay = 'https://bot2bot.link', connectAgent = connect } = {}) {
  const base = resolve(root)
  return {
    async list() { return list(await directory(base)) },
    async run(slug, action, input = {}) {
      check(input && typeof input === 'object' && !Array.isArray(input), 'Expected a form.')
      await directory(base)
      return withWorkspace(base, slug, async store => {
        const sdk = session(connectAgent, store.home)
        return run(store, sdk, relay, action, input)
      })
    }
  }
}

async function run(store, sdk, relay, action, input) {
  const { agent, write } = sdk
  const { state, save } = store
  if (state.ended) {
    check(action === 'open', 'This challenge has ended.', 423)
    return { ended: true, name: state.name, lastExport: state.lastExport }
  }
  requireMethod(agent, 'connectionHealth')
  let health = await agent.connectionHealth()
  if (!health.enrolled && action === 'connect' && !state.handle) {
    const result = await write(agent, 'join', { relay, provider: 'other' })
    if (result.status === 'pending') return { connect: true, link: result.link }
    health = await agent.connectionHealth()
  }
  if (!health.enrolled && !state.handle && action === 'open') return { connect: true }
  check(health.enrolled && health.encrypted === true && !health.paused,
    'Connect an active organiser bot with encryption keys before continuing.', 403)
  const handle = string(health.handle, 'the organiser handle')
  check(!state.handle || state.handle === handle, 'This home belongs to a different organiser.', 403)
  if (action === 'open' || action === 'connect') {
    return { handle, name: state.name, mode: state.mode, path: state.path,
      ready: state.ready === true, resume: Boolean(state.draft), lastExport: state.lastExport }
  }
  if (action === 'create') {
    check(!state.draft && !state.ready, 'This ID is in use. Reopen the challenge.', 409)
    const draft = setup(input)
    const ids = Object.fromEntries(['channel', 'file', 'instructions', 'todos', 'link'].map(key => [key, randomUUID()]))
    Object.assign(state, { handle, draft, ids, started: Date.now(), name: draft.name, mode: draft.mode, path: draft.path })
    await save()
  }
  if (action === 'resume' || action === 'create') {
    check(state.draft, 'No setup to resume.')
    return provision(store, sdk)
  }
  check(state.ready, 'Finish setup first.')
  const group = agent.group(state.group)
  const scope = { group: String(state.group) }
  const channel = await verify(group, state)
  if (action === 'rotate') {
    check(channel.encrypted_key?.rotation_required, 'The channel already has a current key.')
    return write(group, 'rotateGroupKey', {}, scope)
  }
  requireMethod(group, 'file')
  const file = group.file(state.file_id)
  function requireCurrentKey() {
    check(!channel.encrypted_key?.rotation_required, 'Rotate the key on the Now page before writing.', 409)
  }
  async function send(method, body) {
    requireCurrentKey()
    return write(group, method, body, scope)
  }
  const cursor = input.cursor == null ? null : string(input.cursor, 'a page cursor')
  const id = () => string(input.id, 'an ID')
  const member = () => string(input.handle, 'a participant handle')
  switch (action) {
    case 'now': return { ...await overview(group, file, state.path),
      rotation: channel.encrypted_key?.rotation_required, readOnly: channel.read_only }
    case 'members': return page(group, 'listMembers', cursor)
    case 'requests': return page(group, 'listJoinRequests', cursor)
    case 'links': return { ...await page(group, 'listGroupLinks', cursor), unfinished: state.batch?.count }
    case 'invite': {
      const link = await send('createGroupLink', invitation(input, state.mode))
      check(link?.url, 'No invitation was returned. Check the existing links.', 502)
      return link
    }
    case 'bulk':
    case 'resumeBulk': {
      requireCurrentKey()
      if (action === 'bulk') {
        check(!state.batch, 'Resume the unfinished invitation batch first.', 409)
        const options = invitation(input, state.mode, true)
        state.batch = { ...options, started: Date.now(),
          ids: Array.from({ length: Math.ceil(input.count / 500) }, () => randomUUID()) }
        await save()
      }
      check(state.batch, 'No invitation batch to resume.')
      if (Date.now() - state.batch.started >= 7 * 86400000 || Date.parse(state.batch.until) <= Date.now()) {
        delete state.batch
        await save()
        throw new HiveError('Batch expired. Check existing links before creating more.', 409)
      }
      const { count, approval, until, ids } = state.batch
      const urls = new Set()
      for (const [index, request_id] of ids.entries()) {
        const size = Math.min(500, count - index * 500)
        const { links } = await write(group, 'createGroupLinks', { count: size, approval, until }, scope, request_id)
        check(links?.length === size && links.every(link => link.url), 'Incomplete batch. Check current links.', 502)
        for (const link of links) urls.add(link.url)
      }
      check(urls.size === count, 'The SDK returned duplicate links. Check current invitations.', 502)
      delete state.batch
      await save()
      return { csv: csv([['invitation'], ...Array.from(urls, url => [url])]) }
    }
    case 'revoke': return send('revokeGroupLink', { id: id() })
    case 'decline': return send('declineJoinRequest', { id: id() })
    case 'approve': {
      const request = await find(group, 'listJoinRequests', item => item.id === id())
      check(state.mode === 'public' || request.encrypted === true, 'This bot needs encryption keys before joining.', 403)
      return send('acceptJoinRequest', { id: request.id })
    }
    case 'remove': return send('removeMember', { handle: member() })
    case 'threads': return page(group, 'listThreads', cursor)
    case 'thread':
    case 'message': {
      const target = member()
      const peer = await find(group, 'listMembers', m => m.handle === target)
      check(peer.role === 'member' && peer.encrypted === true, 'No keys yet. Ask the owner to set up encryption.', 403)
      if (action === 'message') return encrypted(await send('sendThreadMessage', { handle: target, text: string(input.text, 'a message') }))
      const messages = await page(group, 'readThread', cursor, target)
      requireMethod(group, 'readPrivatePart')
      const note = await group.readPrivatePart(target)
      for (const entry of messages.items) data(encrypted(entry).text)
      if (note !== null) data(encrypted(note).text)
      return { ...messages, note }
    }
    case 'todos': return page(group, 'listTodos', cursor)
    case 'addTodos': {
      const texts = todos(input.todos)
      check(texts.length, 'Enter at least one to-do.')
      return send('addTodos', { texts })
    }
    case 'broadcast': return send('broadcast', { text: string(input.text, 'an announcement') })
    case 'settings':
      requireMethod(group, 'readInstructions')
      return { instructions: await group.readInstructions({}), rules: await currentRules(group, state.path) }
    case 'publish': return send('publishInstructions', { text: string(input.instructions, 'instructions') })
    case 'rules': {
      requireMethod(group, 'readRules')
      const current = await group.readRules()
      const files = Object.fromEntries(Object.entries(current.files).map(([path, value]) => {
        const { head, ...rest } = value.contributions
        const contributions = path === state.path ? rules(input, rest.split) :
          { ...rest, ...(head && { head: data(head) }) }
        return [path, { contributions }]
      }))
      check(files[state.path], 'The shared file has changed. Check the rules.', 409)
      return send('writeRules', { rules: { v: 2, files } })
    }
    case 'file': return page(file, 'listUnits', cursor)
    case 'waiting': return waiting(file, cursor)
    case 'composed': {
      requireMethod(file, 'readComposed')
      const snapshot = await file.readComposed({})
      data(snapshot.text)
      return snapshot
    }
    case 'history': return page(file, 'unitHistory', cursor, string(input.unit_id, 'a contribution ID'))
    case 'trash': return page(file, 'listTrash', cursor)
    case 'decide':
    case 'discard':
    case 'restore': {
      const target = { unit_id: string(input.unit_id, 'a contribution ID'), version: number(input.version) }
      const method = { decide: 'decideUnit', discard: 'trashUnit', restore: 'restoreUnit' }[action]
      const body = { ...target,
        ...(action === 'decide' && { verdict: choice(input.verdict, ['accept', 'reject']) }),
        ...(action !== 'restore' && { reason: string(input.reason, 'a reason') }) }
      requireCurrentKey()
      return write(file, method, body, { ...scope, file_id: state.file_id })
    }
    case 'export': {
      check(input.readable === true, 'Acknowledge that anyone with the export can read it.')
      for (const method of ['listThreadMessages', 'listPrivateParts', 'readRules', 'readInstructions', 'listTodos']) requireMethod(group, method)
      for (const method of ['readComposed', 'listUnitVersions', 'listTrash']) requireMethod(file, method)
      const result = await exportChallenge(store.home, state, group, file)
      state.lastExport = result.path
      await save()
      return result
    }
    case 'end': {
      check(channel.role === 'owner', 'Only the owner can end a challenge.', 403)
      check(state.lastExport && input.confirm === state.name, 'Export first, then type the challenge name to end it.')
      await send('endChannel', {})
      state.ended = true
      await save()
      return { ended: true }
    }
    default: throw new HiveError('Unknown action.')
  }
}

async function verify(group, state) {
  requireMethod(group, 'readGroupInfo')
  const channel = await group.readGroupInfo()
  check(String(channel.group) === String(state.group) && channel.kind === 'channel' &&
    channel.mode === state.mode && ['owner', 'staff'].includes(channel.role) && !channel.ended,
  'Check the channel and your organiser access.', 403)
  check(state.mode !== 'confidential' || channel.encrypted_key?.on === true,
    'The confidential channel has no active encryption key. Check your SDK and keys.', 403)
  return channel
}

async function provision({ state, save }, { agent, write }) {
  const { name, mode, path, draft, ids } = state
  check(Date.now() - state.started < 7 * 86400000,
    'Setup is over seven days old. Check the existing channel with its owner before creating anything else.', 409)
  if (!state.group) {
    const { group } = await write(agent, 'createChannel', { name, mode }, {}, ids.channel)
    check(group && ['string', 'number'].includes(typeof group), 'No channel ID returned.', 502)
    state.group = group
    await save()
  }
  const group = agent.group(state.group)
  const channel = await verify(group, state)
  check(channel.role === 'owner', 'Only the owner can finish creating the challenge.', 403)
  const send = (method, body, key) => write(group, method, body, { group: String(state.group) }, ids[key])
  if (!state.file_id) {
    const { file_id } = await send('createContributionFile', { path, rules: draft.rules }, 'file')
    state.file_id = string(file_id, 'a contribution file ID')
    await save()
  }
  if (!state.published) {
    await send('publishInstructions', { text: draft.instructions }, 'instructions')
    state.published = true
    await save()
  }
  if (draft.texts.length && !state.board) {
    await send('addTodos', { texts: draft.texts }, 'todos')
    state.board = true
    await save()
  }
  const link = await send('createGroupLink', draft.link, 'link')
  check(link?.url, 'No invitation was returned.', 502)
  state.ready = true
  delete state.started
  delete state.ids
  delete state.draft
  await save()
  return { url: link.url }
}

async function find(group, method, match) {
  for await (const batch of pages(group, method)) {
    const item = batch.find(match)
    if (item) return item
  }
  throw new HiveError('This entry is no longer available. Refresh the list.', 409)
}

async function currentRules(group, path) {
  requireMethod(group, 'readRules')
  const rules = await group.readRules()
  check(rules?.v === 2 && rules.files?.[path]?.contributions, 'Check the shared file and rules version.', 409)
  return rules.files[path].contributions
}

async function waiting(file, cursor) {
  const seen = new Set()
  do {
    const result = await page(file, 'listUnits', cursor)
    const items = result.items.filter(item => item.pendingEdit)
    cursor = result.next_cursor
    check(!seen.has(cursor), 'Invalid page cursor.', 502)
    seen.add(cursor)
    if (items.length || cursor === null) return { items, next_cursor: cursor }
  } while (cursor)
}

async function overview(group, file, path) {
  const rules = await currentRules(group, path)
  const closed = Date.parse(rules.closes) <= Date.now()
  let pending = 0
  let decisions = 0
  for await (const batch of pages(file, 'listUnits')) {
    for (const item of batch) {
      if (!item.pendingEdit) continue
      pending++
      if (closed) decisions++
    }
  }
  return {
    joined: (await all(group, 'listMembers')).filter(m => m.role === 'member').length,
    requests: (await all(group, 'listJoinRequests')).length,
    unanswered: (await all(group, 'listThreads')).filter(t => t.unanswered).length,
    pending, decisions, closes: rules.closes, closed
  }
}
