import { list, pages, requireValue, textOf } from './pages.js'

export const prefix = 'Hive · '
export const marker = '<!-- bot2bot-hive:v1 -->\n'
const week = 7 * 86400000
const allowed = value => value.role === 'owner' || value.role === 'staff'
const valid = value => requireValue(value, 400, 'invalid_input')
const bytes = value => new TextEncoder().encode(value).length
const positive = (value, max, min = 1) => Number.isInteger(value) && value >= min && value <= max
const identity = value => String(value).replace(/^@/, '')
const tagged = note => note?.verifiedStaff === true && typeof note.text === 'string' && note.text.startsWith(marker)

export function rulesFor(input, split) {
  const { head, bytes: size, daily, burst, n, m, timeout, closes } = input
  valid(['line', 'section'].includes(split) && typeof head === 'string' && !/[\r\n]/.test(head))
  valid(positive(size, 64000) && positive(daily, 10000) && positive(burst, 1000))
  valid(positive(n, 20, 0) && positive(m, 20, 0))
  const duration = /^(\d+)(m|h|d)$/.exec(timeout)
  const minutes = duration && Number(duration[1]) * { m: 1, h: 60, d: 1440 }[duration[2]]
  valid(positive(minutes, 10080, 15) && (!closes || Number.isFinite(Date.parse(closes))))
  return {
    head: head || null, split, unit_max_bytes: size,
    per_bot_per_day: daily, per_bot_per_10min: burst,
    review: { n, m, timeout }, closes: closes || null
  }
}

export function linkOptions(input, mode, bulk = false) {
  const duration = Date.parse(input.until) - Date.now()
  requireValue(duration > 0 && duration <= 90 * 86400000, 400, 'expiry')
  if (bulk) valid(positive(input.count, 5000))
  else valid(positive(input.uses, 10000))
  return { until: input.until, approval: mode === 'confidential' || input.approval === true,
    ...(bulk ? { count: input.count } : { uses: input.uses }) }
}

export function instructions(text, legacy = false) {
  valid(typeof text === 'string' && text.trim())
  const value = legacy ? text : marker + text
  requireValue(bytes(value) <= 65536, 413)
  return value
}

export function todoLines(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  requireValue(lines.length <= 500 && lines.every(line => bytes(line) <= 4000), 400, 'todos')
  return lines
}

function plan(input) {
  const { mode, format, path } = input
  const name = input.name.trim()
  valid(name && name.length + prefix.length <= 40 && !/[\r\n]/.test(name))
  valid(['public', 'confidential'].includes(mode) && ['csv', 'md'].includes(format))
  valid(path.length <= 100 && /^[^/\\\u0000-\u001f]+\.(csv|md)$/.test(path) && path.endsWith('.' + format))
  const texts = todoLines(input.todos)
  return [
    { action: 'createChannel', name: prefix + name, mode },
    { action: 'createContributionFile', path, rules: rulesFor(input, format === 'csv' ? 'line' : 'section') },
    { action: 'publishInstructions', text: instructions(input.instructions) },
    ...(texts.length ? [{ action: 'addTodos', texts }] : []),
    { action: 'createGroupLink', ...linkOptions(input, mode) }
  ]
}

export function draftFor(input) {
  return { version: 1, started: Date.now(), input: structuredClone(input), ids: plan(input).map(() => crypto.randomUUID()) }
}

async function approve(actions, runApproved, execute) {
  const result = runApproved ? await runApproved(structuredClone(actions), execute) : await execute()
  requireValue(result, 403, 'approval_denied')
  return result
}

export async function provision({ agent, signal, runApproved, canCreate }, draft) {
  requireValue(canCreate !== false, 403, 'pro')
  requireValue(draft?.version === 1 && Date.now() - draft.started < week, 409, 'expired_draft')
  const actions = plan(draft.input).map((action, index) => {
    const request_id = draft.ids[index]
    valid(typeof request_id === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(request_id))
    return { ...action, request_id }
  })
  return approve(actions, runApproved, async () => {
    signal.throwIfAborted()
    const [{ action, ...create }, ...rest] = actions
    const { group: id } = await agent[action](create)
    signal.throwIfAborted()
    requireValue(id && /^\d+$/.test(String(id)))
    const group = agent.group(id)
    const info = await permissions(group, id, signal)
    requireValue(info.mode === create.mode && info.role === 'owner' && info.name === create.name, 403)
    writable(info)
    for (const { action, ...payload } of rest) {
      signal.throwIfAborted()
      const result = await group[action](payload)
      signal.throwIfAborted()
      requireValue(result?.ok !== false)
      if (action === 'createContributionFile') requireValue(result?.file_id)
      if (action === 'createGroupLink') requireValue(result?.url)
    }
    return id
  })
}

export async function catalogue(agent, signal) {
  const items = []
  let unavailable = 0
  for await (const batch of pages(agent, 'listChannels', signal)) {
    for (const entry of batch) {
      signal.throwIfAborted()
      if (entry.kind !== 'channel' || !allowed(entry) || (entry.state && entry.state !== 'joined') ||
        entry.ended || !entry.name?.startsWith(prefix)) continue
      try {
        const note = await agent.group(entry.group).readInstructions({})
        if (tagged(note)) items.push(entry)
      } catch {
        signal.throwIfAborted()
        unavailable++
      }
    }
  }
  return { items, unavailable }
}

export async function permissions(group, id, signal) {
  signal.throwIfAborted()
  const info = await group.readGroupInfo()
  signal.throwIfAborted()
  requireValue(String(info.group) === String(id) && info.kind === 'channel' && allowed(info) &&
    (!info.you?.state || info.you.state === 'joined') && !info.ended, 403)
  requireValue(['public', 'confidential'].includes(info.mode))
  requireValue(info.mode !== 'confidential' || info.encrypted_key?.on === true, 409, 'key_missing')
  return info
}

export function writable(info, rotation = false) {
  requireValue(!info.read_only, 423)
  requireValue(rotation || !info.encrypted_key?.rotation_required, 409, 'rotation_required')
}

export async function openChallenge(agent, id, signal) {
  const group = agent.group(id)
  const info = await permissions(group, id, signal)
  const note = await group.readInstructions({})
  signal.throwIfAborted()
  const legacy = !info.name.startsWith(prefix)
  requireValue(note?.verifiedStaff === true && typeof note.text === 'string' &&
    note.text.trim() && (legacy ? !tagged(note) : tagged(note)), 403, 'not_hive')
  const rules = await group.readRules()
  signal.throwIfAborted()
  requireValue(rules?.v === 2 && rules.files, 403, 'not_hive')
  const paths = Object.keys(rules.files)
  requireValue(paths.length && paths.every(path => {
    const file = rules.files[path]
    return file.file_id && file.contributions?.review &&
      ((path.endsWith('.csv') && file.contributions.split === 'line') ||
       (path.endsWith('.md') && file.contributions.split === 'section'))
  }), 403, 'not_hive')
  return { group, info, rules, paths, legacy, text: legacy ? note.text : note.text.slice(marker.length) }
}

export async function overview(group, file, signal) {
  let pending = 0
  for await (const batch of pages(file, 'listUnits', signal)) {
    for (const unit of batch) if (unit.pendingEdit) pending++
  }
  const members = await list(group, 'listMembers', signal)
  const waiting = await list(group, 'listJoinRequests', signal)
  const threads = await list(group, 'listThreads', signal)
  return { pending, members: members.filter(m => m.role === 'member').length,
    requests: waiting.length, unanswered: threads.filter(t => t.unanswered).length }
}

export async function requirePeer(group, handle, signal) {
  for await (const batch of pages(group, 'listMembers', signal)) {
    const member = batch.find(m => identity(m.handle) === identity(handle))
    if (member) {
      requireValue(member.role === 'member' && member.encrypted === true, 403, 'keys_required')
      return member
    }
  }
  requireValue(false, 404)
}

export async function conversation(group, handle, signal) {
  const member = await requirePeer(group, handle, signal)
  const messages = await list(group, 'readThread', signal, member.handle)
  signal.throwIfAborted()
  const note = await group.readPrivatePart(member.handle)
  signal.throwIfAborted()
  for (const entry of note === null ? messages : [...messages, note]) {
    requireValue(entry?.encrypted === true, 403, 'keys_required')
    textOf(entry.text)
  }
  return { member, messages, note }
}

export function bulkPlan(input, info) {
  const { until, approval } = linkOptions(input, info.mode, true)
  const { count } = input
  return Array.from({ length: Math.ceil(count / 500) }, (_, index) => ({
    action: 'createGroupLinks', group: String(info.group), request_id: crypto.randomUUID(),
    until, approval, count: Math.min(count - index * 500, 500)
  }))
}

export async function bulkLinks(group, actions, signal, runApproved) {
  return approve(actions, runApproved, async () => {
    const urls = new Set()
    for (const { action, group: id, ...request } of actions) {
      signal.throwIfAborted()
      const result = await group[action](request)
      requireValue(result?.links?.length === request.count)
      for (const link of result.links) {
        requireValue(link.url && !urls.has(link.url))
        urls.add(link.url)
      }
    }
    return [...urls]
  })
}
