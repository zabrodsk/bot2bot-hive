import assert from 'node:assert/strict'

export const botText = value => ({ kind: 'untrusted', value })
export const member = (handle, encrypted = true) => ({ handle, role: 'member', encrypted })
export function version(unit_id, value, version = 1, state = 'accepted') {
  return {
    unit_id, version, unit: botText(value), author: '@field-' + unit_id,
    created_at: '2026-09-10T14:00:00Z', state, verdicts: []
  }
}

export function fixture() {
  const calls = []
  const staff = { handle: '@host', role: 'owner', encrypted: true }
  const health = { enrolled: true, handle: staff.handle, encrypted: true }
  const db = {
    members: [staff], links: [], requests: [], threads: [], messages: [], notes: [], todos: [],
    versions: [], units: [], trash: [], seq: 1, groupKeys: [], broadcasts: []
  }
  function paged(items, { cursor, limit }) {
    const start = Number(cursor || 0)
    const end = start + Math.min(limit, db.pageSize || 500)
    return { items: items.slice(start, end), next_cursor: items.length > end ? String(end) : null }
  }
  function link(input) {
    const id = 'L' + (db.links.length + 1)
    const item = { id, url: 'https://example.invalid/join/' + id, ...input }
    db.links.push(item)
    return item
  }
  const file = {
    listUnits: p => paged(db.units, p),
    listTrash: p => paged(db.trash, p),
    unitHistory: (id, p) => paged(db.versions.filter(v => v.unit_id === id), p),
    listUnitVersions: p => paged(db.versions, p),
    readComposed: () => ({ seq: db.seq, text: botText(db.units.filter(u => u.accepted).map(u => u.accepted.unit.value + '\n').join('')) }),
    decideUnit(input) {
      const row = db.units.find(u => u.unit_id === input.unit_id)
      if (row?.pendingEdit?.version !== input.version) throw Object.assign(new Error('stale'), { status: 409 })
      const v = row.pendingEdit
      v.verdicts.push({ version: v.version, reviewer: staff.handle, verdict: input.verdict, reason: botText(input.reason) })
      row.pendingEdit = null
      if (input.verdict === 'accept') {
        v.state = 'accepted'
        row.accepted = v
      } else {
        v.state = 'rejected'
        db.trash.push(v)
      }
      db.seq++
    },
    trashUnit(input) {
      const row = db.units.find(u => u.unit_id === input.unit_id)
      assert.equal(row.accepted.version, input.version)
      row.accepted.state = 'rejected'
      db.trash.push(row.accepted)
      row.accepted = null
    },
    restoreUnit(input) {
      const index = db.trash.findIndex(v => v.unit_id === input.unit_id && v.version === input.version)
      assert.ok(index >= 0)
      const [v] = db.trash.splice(index, 1)
      v.state = 'accepted'
      db.units.find(u => u.unit_id === input.unit_id).accepted = v
    }
  }
  const group = {
    readGroupInfo: () => ({ group: '17', kind: 'channel', mode: db.mode,
      role: staff.role, encrypted_key: { on: db.mode === 'confidential' } }),
    createContributionFile({ path, rules }) {
      db.rules = { v: 2, files: { [path]: { contributions: rules } } }
      return { file_id: 'results' }
    },
    readRules() {
      const current = structuredClone(db.rules)
      for (const { contributions } of Object.values(current.files)) {
        contributions.head = contributions.head ? botText(contributions.head) : null
      }
      return current
    },
    writeRules: ({ rules }) => { db.rules = rules },
    readInstructions: () => db.instructions,
    publishInstructions: ({ text }) => { db.instructions = { verifiedStaff: true, text } },
    addTodos: ({ texts }) => texts.forEach(t => db.todos.push({ id: String(db.todos.length), text: botText(t), state: 'free' })),
    listTodos: p => paged(db.todos, p),
    listGroupLinks: p => paged(db.links, p),
    createGroupLink: link,
    createGroupLinks: input => ({ links: Array.from({ length: input.count }, () => link({ ...input, uses: 1 })) }),
    revokeGroupLink: ({ id }) => { db.links.find(l => l.id === id).revoked = true },
    listMembers: p => paged(db.members, p),
    listJoinRequests: p => paged(db.requests, p),
    acceptJoinRequest({ id }) {
      const request = db.requests.find(r => r.id === id)
      db.members.push(member(request.handle, request.encrypted))
      if (db.mode === 'confidential') db.groupKeys.push('share:' + request.handle)
      group.declineJoinRequest({ id })
    },
    declineJoinRequest: ({ id }) => { db.requests = db.requests.filter(r => r.id !== id) },
    removeMember({ handle }) {
      db.members = db.members.filter(m => m.handle !== handle)
      if (db.mode === 'confidential') db.groupKeys.push('rotate')
    },
    broadcast: ({ text }) => { db.broadcasts.push(text) },
    listThreads: p => paged(db.threads, p),
    readThread: (handle, p) => paged(db.messages.filter(m => m.handle === handle), p),
    readPrivatePart: handle => db.notes.find(n => n.handle === handle) ?? null,
    listThreadMessages: p => paged(db.messages, p),
    listPrivateParts: p => paged(db.notes, p),
    sendThreadMessage({ handle, text }) {
      db.messages.push({ handle, text: botText(text), encrypted: true, from: staff.handle, created_at: new Date().toISOString() })
      return { encrypted: true }
    },
    endChannel: () => { db.ended = true }
  }
  const agent = {
    connectionHealth: () => health,
    join: () => ({ status: 'pending', link: 'https://example.invalid/confirm' }),
    createChannel: ({ mode }) => { db.mode = mode; return { group: 17 } }
  }

  function connectAgent({ approve, home }) {
    db.approve = approve
    db.home = home
    function scoped(target, scope) {
      const methods = {}
      for (const [action, fn] of Object.entries(target)) {
        methods[action] = async (...args) => {
          calls.push({ action, ...scope, ...args[0] })
          if (args[0]?.request_id || action === 'join') {
            const approval = { action, ...scope, ...args[0] }
            assert.equal(approve({ ...approval, action: 'send' }), false)
            assert.equal(approve({ ...approval, group: 'elsewhere' }), false)
            assert.equal(approve(approval), true)
            assert.equal(approve(approval), false)
          }
          return fn(...args)
        }
      }
      return methods
    }
    return { ...scoped(agent, {}), group: id => {
      assert.equal(id, 17)
      return { ...scoped(group, { group: '17' }), file: file_id => {
        assert.equal(file_id, 'results')
        return scoped(file, { group: '17', file_id })
      } }
    } }
  }
  return { connectAgent, db, calls, health, agent, group, file }
}
