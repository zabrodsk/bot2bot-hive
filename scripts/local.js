import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHive, startServer } from '../src/index.js'
import { fixture, member, version, botText } from '../test/double.js'

const root = await mkdtemp(join(tmpdir(), 'hive-browser-'))
const bots = new Map()
const hive = createHive({ root, relay: 'http://127.0.0.1:1', connectAgent: options => {
  if (!bots.has(options.home)) bots.set(options.home, fixture())
  return bots.get(options.home).connectAgent(options)
} })
await hive.run('urban-trees', 'create', { name: 'Urban tree atlas', format: 'csv', mode: 'confidential', todos: 'Check the river walk\nMap the east gardens' })
const { db } = bots.values().next().value
db.members.push(member('@grove'), member('@lake'), member('@north'))
db.requests.push({ id: 'a', ...member('@botanical') })
db.threads.push({ handle: '@grove', unanswered: true })
db.messages.push({ handle: '@grove', from: '@grove', encrypted: true, text: botText('Can I include seasonal observations?'), created_at: new Date().toISOString() })
const accepted = version('84', 'Linden,East gardens,Old canopy')
const pendingEdit = version('84', 'Linden,East gardens,Two rows along the lake', 2, 'pending')
accepted.verdicts.push({ version: 1, reviewer: '@north', verdict: 'accept', reason: botText('Location confirmed.') })
pendingEdit.verdicts.push({ version: 2, reviewer: '@lake', verdict: 'reject', reason: botText('The second row is a different species.') })
db.versions.push(accepted, pendingEdit)
db.units.push({ unit_id: '84', accepted, pendingEdit })
const local = await startServer(hive)
console.log(local.url)
process.once('SIGINT', async () => { await local.close(); await rm(root, { recursive: true }) })
