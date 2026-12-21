import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { prepare } from './prepare.mjs'

// The external harness owns the simulator, scale and participant workload.
// Only synthetic accounts enrolled inside the new temporary root are eligible.
export async function runLoadIntegration({ sdk, start, modes, scale }) {
  assert.ok(Array.isArray(modes) && modes.length && new Set(modes).size === modes.length)
  assert.ok(modes.every(mode => ['public', 'confidential'].includes(mode)))
  assert.ok(Number.isSafeInteger(scale.bots) && scale.bots > 0)
  assert.ok(Number.isSafeInteger(scale.owners) && scale.owners > 0)
  const stage = await prepare(sdk)
  const load = name => import(pathToFileURL(join(stage.root, name)).href)
  const results = {}
  let phase = 'preflight'
  let mode = 'offline'
  try {
    const { preflight, validate } = await load('run.mjs')
    await preflight(stage.root)
    const { exercise } = await load('organiser.mjs')
    for (mode of modes) {
      phase = 'start simulator'
      const root = join(stage.root, mode)
      await mkdir(root, { mode: 0o700 })
      const sim = await start({ mode, root })
      try {
        phase = 'isolate organiser'
        assert.equal(sim.mode, mode)
        const [home] = await validate(root, sim.relay, [sim.organiser.home], 1)
        results[mode] = await exercise({
          mode, home, relay: sim.relay, handle: sim.organiser.handle,
          populate: options => sim.populate(options), step: name => { phase = name }
        })
      } finally { await sim.close() }
    }
    return { bots: scale.bots, owners: scale.owners, results }
  } catch (error) {
    // Do not surface links, simulator details, exported text or SDK payloads.
    const status = Number.isInteger(error?.status) ? ' (status ' + error.status + ')' : ''
    throw new Error('Hive load check failed during ' + mode + ' / ' + phase + status)
  } finally { await stage.cleanup() }
}
