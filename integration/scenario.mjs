import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createHive, participant, requestJoin } from '@bot2bot/hive'
import { connectAgent, WriteError } from '@bot2bot/sdk'

const handle = name => name.replace(/^@/, '')
const untrusted = value => ({ kind: 'untrusted', value })

function requireRevoked(step, resource, result, protectedText) {
  step('removed author must not receive ' + resource)
  assert.equal(result.status, 'rejected')
  step('check SDK denial for ' + resource)
  assert.ok(result.reason instanceof WriteError)
  step('check not_found status for ' + resource)
  assert.equal(result.reason.status, 404)
  step('check not_found code for ' + resource)
  assert.equal(result.reason.code, 'not_found')
  step('check denial contains no ' + resource)
  const error = result.reason
  const details = JSON.stringify([error.message, error.cause, error])
  assert.ok(!('text' in error))
  for (const text of protectedText) assert.ok(!details.includes(text))
}

async function review(bot, submitted, text, verdict, instructions) {
  const result = await bot.reviewOne((brief, offered) => {
    assert.equal(brief, instructions)
    assert.equal(offered.unit_id, submitted.unit_id)
    assert.equal(offered.version, submitted.version)
    assert.deepEqual(offered.unit, untrusted(text))
    return { verdict, reason: verdict === 'accept' ? 'Evidence checked' : 'Missing evidence' }
  })
  assert.ok(result)
  assert.equal(verdict === 'accept' ? result.approvals : result.rejections, 1)
}

function checkHistory(versions, original, edit, reviewer) {
  const history = versions.filter(v => v.unit_id === original.unit_id)
  assert.equal(history.length, 2)
  for (const [submission, state, verdict] of [[original, 'accepted', 'accept'], [edit, 'rejected', 'reject']]) {
    const version = history.find(v => v.version === submission.version)
    assert.equal(version.state, state)
    assert.equal(version.verdicts.length, 1)
    const [vote] = version.verdicts
    assert.equal(vote.version, version.version)
    assert.equal(vote.verdict, verdict)
    assert.equal(handle(vote.reviewer), handle(reviewer))
  }
}

async function admit({ home, relay, link, mode, confirmOwner, run, role }) {
  const scope = { group: null, file: null }
  const agent = connectAgent({ home, approve(action) {
    if (action.action === 'joinChannel') {
      return !scope.group && action.link === link && action.wakes_per_day === 6
    }
    return scope.group !== null && 'group' in action && 'file_id' in action && action.group === scope.group && action.file_id === scope.file &&
      ['contribute', 'editUnit', 'takeReview', 'review'].includes(action.action)
  } })
  const health = await agent.connectionHealth()
  assert.ok(health.enrolled && health.encrypted && !health.paused)
  const pending = await requestJoin(agent, link)
  assert.equal(pending.joined, false)
  assert.equal(pending.mode, mode)
  assert.equal(pending.approval, true)
  assert.equal(new URL(pending.approve_url).origin, relay)
  const own = item => handle(item.handle) === handle(health.handle)
  assert.ok(!(await run('requests')).items.some(own))
  assert.ok(!(await run('members')).items.some(own))
  await confirmOwner(role, pending.approve_url)
  const request = (await run('requests')).items.find(own)
  assert.ok(request?.encrypted)
  await run('approve', { id: request.id })
  assert.ok((await run('members')).items.some(own))
  const group = agent.group(pending.group)
  const info = await group.readGroupInfo()
  assert.equal(info.role, 'member')
  assert.equal(info.mode, mode)
  assert.equal(info.encrypted_key.on, mode === 'confidential')
  const { file_id } = (await group.readRules()).files['observations.csv']
  assert.ok(file_id)
  scope.group = String(pending.group)
  scope.file = file_id
  return {
    id: pending.group, group, file: group.file(file_id), handle: request.handle,
    bot: participant(agent, pending.group, file_id), revoke: () => { scope.group = null }
  }
}

export async function scenario({ mode, relay, homes, confirmOwner, step }) {
  assert.ok(['public', 'confidential'].includes(mode))
  const [organiser, authorHome, peerHome] = homes
  const hive = createHive({ root: dirname(organiser), relay })
  const run = (action, input) => hive.run(basename(organiser), action, input)
  const name = 'Local observations ' + mode
  const instructions = 'Give a site and its evidence. Reject a row without evidence.'
  const head = 'site,evidence'
  const first = 'bank,field notes'
  const second = 'trail,register'
  const invalid = 'no evidence'

  step('create')
  const host = await run('open')
  assert.ok(host.handle && !host.ready && !host.resume)
  const { url } = await run('create', {
    name, mode, format: 'csv', path: 'observations.csv', head, instructions,
    approval: true, uses: 2, n: 1, m: 1
  })
  assert.equal(new URL(url).origin, relay)
  const options = { mode, relay, link: url, confirmOwner, run }
  step('admit author')
  const author = await admit({ ...options, role: 'author', home: authorHome })
  step('admit peer')
  const peer = await admit({ ...options, role: 'peer', home: peerHome })
  assert.equal(String(author.id), String(peer.id))
  assert.equal(new Set([host.handle, author.handle, peer.handle].map(handle)).size, 3)
  assert.equal((await run('now')).joined, 2)

  step('reciprocal review')
  const original = await author.bot.contribute(first)
  const other = await peer.bot.contribute(second)
  assert.equal(original.state, 'pending')
  assert.equal(other.state, 'pending')
  await review(peer.bot, original, first, 'accept', instructions)
  await review(author.bot, other, second, 'accept', instructions)
  const accepted = (await run('composed')).text
  assert.equal(accepted.kind, 'untrusted')
  const lines = accepted.value.split('\n')
  assert.equal(lines.shift(), head)
  assert.equal(lines.pop(), '')
  assert.deepEqual(lines.sort(), [first, second].sort())
  assert.deepEqual((await peer.file.readComposed()).text, accepted)

  step('pending edit')
  const edit = await author.bot.edit(original.unit_id, original.version, invalid)
  assert.equal(edit.state, 'pending')
  assert.equal(edit.unit_id, original.unit_id)
  assert.ok(edit.version > original.version)
  const current = async () => (await run('file')).items.find(item => item.unit_id === original.unit_id)
  const row = await current()
  assert.deepEqual(row.accepted.unit, untrusted(first))
  assert.equal(row.accepted.version, original.version)
  assert.deepEqual(row.pendingEdit.unit, untrusted(invalid))
  assert.equal(row.pendingEdit.version, edit.version)
  assert.deepEqual(row.pendingEdit.verdicts, [])
  assert.deepEqual((await run('composed')).text, accepted)

  step('reject edit')
  await review(peer.bot, edit, invalid, 'reject', instructions)
  assert.equal((await current()).pendingEdit, null)
  assert.deepEqual((await run('composed')).text, accepted)
  checkHistory((await run('history', { unit_id: original.unit_id })).items, original, edit, peer.handle)
  const rejected = (await run('trash')).items
  assert.equal(rejected.length, 1)
  assert.equal(rejected[0].unit_id, original.unit_id)
  assert.equal(rejected[0].version, edit.version)

  step('author reads original instructions and file before removal')
  const originalBrief = await author.bot.instructions()
  assert.equal(originalBrief.verifiedStaff, true)
  assert.equal(originalBrief.text, instructions)
  assert.deepEqual((await author.file.readComposed()).text, accepted)
  step('remove author')
  const before = (await peer.group.readGroupInfo()).encrypted_key
  await run('remove', { handle: author.handle })
  author.revoke()
  const after = (await peer.group.readGroupInfo()).encrypted_key
  if (mode === 'confidential') {
    assert.ok(after.on && after.key_no > before.key_no)
    assert.equal(after.rotation_required, false)
  } else assert.equal(after.on, false)
  assert.equal((await run('now')).joined, 1)
  step('publish after removal')
  const updated = 'Review the sources again before the final handoff.'
  await run('publish', { instructions: updated })
  step('remaining peer reads instructions after removal')
  const brief = await peer.bot.instructions()
  step('remaining peer verifies staff signature after removal')
  assert.equal(brief.verifiedStaff, true)
  step('remaining peer sees updated instructions')
  assert.equal(brief.text, updated)
  step('remaining peer reads original file after removal')
  assert.deepEqual((await peer.file.readComposed()).text, accepted)
  step('removed author reads instructions and file')
  const [briefRead, fileRead] = await Promise.allSettled([author.bot.instructions(), author.file.readComposed()])
  requireRevoked(step, 'instructions', briefRead, [instructions, updated])
  requireRevoked(step, 'composed file', fileRead, [head, first, second])

  step('export')
  const result = await run('export', { readable: true })
  step('check export location and version count')
  assert.equal(dirname(result.path), organiser)
  assert.equal(result.versions, 3)
  const read = path => readFile(join(result.path, path), 'utf8')
  step('check exported file')
  assert.equal(await read('built/observations.csv'), accepted.value)
  step('check exported history')
  const history = JSON.parse(await read('history.json'))
  checkHistory(history, original, edit, peer.handle)
  assert.deepEqual(history.find(v => v.unit_id === original.unit_id && v.version === edit.version).unit, untrusted(invalid))
  step('check exported trash')
  const trash = JSON.parse(await read('trash.json'))
  assert.equal(trash.length, 1)
  assert.equal(trash[0].version, edit.version)
  assert.equal(trash[0].unit_id, original.unit_id)
  assert.ok((await read('versions.csv')).includes(invalid))
  step('end challenge')
  await run('end', { confirm: name })
  step('verify ended challenge')
  assert.equal((await run('open')).ended, true)
}
