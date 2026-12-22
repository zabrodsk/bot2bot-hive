import { pages, requireValue as check, textOf as data } from './pages.js'

export function csv(rows) {
  return rows.map(row => row.map(value => {
    const text = String(value ?? '')
    const safe = /^[\s\u0000-\u001f]*[=+@\-\t\r\n]/.test(text) ? "'" + text : text
    return '"' + safe.replaceAll('"', '""') + '"'
  }).join(',')).join('\r\n') + '\r\n'
}

function version(item) {
  data(item.unit)
  check(Array.isArray(item.verdicts))
  for (const vote of item.verdicts) {
    if (vote.reason != null) data(vote.reason)
  }
}

function encrypted(item) {
  check(item?.encrypted === true, 403)
  data(item.text)
}

// Keep SDK transport metadata out of the archive, including the verdicts CSV.
function json(value) {
  return JSON.stringify(value, (key, item) =>
    /(?:urls?|credentials?|tokens?|password|secret|keys?|authorization|cookies?)$/i.test(key) ? undefined : item)
}

function csvChunk(rows) {
  // Escape each page as part of the same JSON string.
  return new Blob([json(csv(rows)).slice(1, -1)])
}

// Encode one page at a time. Only the completed Blob is returned to the caller.
async function records(target, method, signal, validate, onPage) {
  /** @type {BlobPart[]} */
  const parts = ['[']
  for await (const batch of pages(target, method, signal)) {
    signal?.throwIfAborted()
    if (!batch.length) continue
    for (const item of batch) validate(item)
    if (parts.length > 1) parts.push(',')
    parts.push(new Blob([json(batch).slice(1, -1)]))
    onPage?.(batch)
  }
  return new Blob([...parts, ']'])
}

async function snapshot(file, signal) {
  signal?.throwIfAborted()
  const result = await file.readComposed({})
  signal?.throwIfAborted()
  check(result?.seq != null, 409)
  return { seq: result.seq, composed: data(result.text) }
}

async function access(group, info, signal) {
  signal?.throwIfAborted()
  const current = await group.readGroupInfo()
  signal?.throwIfAborted()
  check(current?.group != null && String(current.group) === String(info.group) &&
    current.kind === 'channel' && !current.ended && ['owner', 'staff'].includes(current.role) &&
    ['public', 'confidential'].includes(current.mode) && current.mode === info.mode &&
    (current.mode === 'public' || current.encrypted_key?.on === true), 403)
  return current
}

export async function buildExport({ group, info, rules, signal }) {
  try {
    const current = await access(group, info, signal)
    check(rules?.v === 2 && rules.files && typeof rules.files === 'object' && !Array.isArray(rules.files), 409)
    const instructions = await group.readInstructions({})
    signal?.throwIfAborted()
    if (instructions !== null) {
      if (instructions.verifiedStaff === true) check(typeof instructions.text === 'string')
      else data(instructions.text)
    }
    const challenge = {
      group: current.group, kind: current.kind, name: current.name, mode: current.mode,
      exported_at: new Date().toISOString(), rules, instructions
    }
    /** @type {BlobPart[]} */
    const parts = ['{"challenge":', json(challenge), ',"files":[']
    const revisions = new Map()
    for (const [path, { file_id, contributions }] of Object.entries(rules.files)) {
      signal?.throwIfAborted()
      check(path && typeof file_id === 'string' && file_id && !revisions.has(file_id) &&
        contributions && typeof contributions === 'object', 409)
      if (contributions.head != null) data(contributions.head)
      const file = group.file(file_id)
      const { seq, composed } = await snapshot(file, signal)
      if (revisions.size) parts.push(',')
      revisions.set(file_id, { file, seq })
      const table = [csvChunk([['unit_id', 'version', 'author', 'created_at', 'state', 'unit', 'verdicts']])]
      const history = await records(file, 'listUnitVersions', signal, version, batch => {
        const rows = batch.map(v => [v.unit_id, v.version, v.author, v.created_at, v.state, data(v.unit), json(v.verdicts)])
        table.push(csvChunk(rows))
      })
      const trash = await records(file, 'listTrash', signal, version)
      parts.push(new Blob([json({ path, file_id, contributions, seq, composed }).slice(0, -1),
        ',"history":', history, ',"versionsCsv":"', ...table,
        '","trash":', trash, '}']))
    }
    parts.push('],"todos":', await records(group, 'listTodos', signal, item => data(item.text)),
      ',"messages":', await records(group, 'listThreadMessages', signal, encrypted),
      ',"privateParts":', await records(group, 'listPrivateParts', signal, encrypted), '}')
    await access(group, info, signal)
    for (const { file, seq } of revisions.values()) {
      check((await snapshot(file, signal)).seq === seq, 409)
    }
    signal?.throwIfAborted()
    return new Blob(parts, { type: 'application/json' })
  } catch (error) {
    // Never propagate SDK payloads, private URLs or custom abort reasons to the UI.
    if (signal?.aborted || error?.name === 'AbortError') throw new DOMException('', 'AbortError')
    const status = [403, 409, 413, 423, 429].includes(error?.status) ? error.status : 502
    throw Object.assign(new Error(), { status })
  }
}
