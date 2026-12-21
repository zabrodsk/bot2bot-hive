import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { prepare } from './prepare.mjs'

// The simulator owns all accounts, owner sessions and consent. It calls
// this entry point from a disposable process and never supplies an SDK.
export async function runIntegration({ sdk, start }) {
  if (typeof start !== 'function') throw new Error('An isolated simulator with owner confirmation is required.')
  const stage = await prepare(sdk)
  let mode = 'offline'
  let phase = 'SDK preflight'
  try {
    const { preflight, run } = await import(pathToFileURL(join(stage.root, 'run.mjs')).href)
    await preflight(stage.root)
    for (mode of ['public', 'confidential']) {
      phase = 'start simulator'
      const root = join(stage.root, mode)
      await mkdir(root, { mode: 0o700 })
      const sim = await start({ mode, root })
      try {
        phase = 'check simulator isolation'
        if (typeof sim.confirmOwner !== 'function' || typeof sim.close !== 'function') throw new Error()
        await run({
          mode, root, relay: sim.relay, homes: sim.homes,
          confirmOwner: (role, url) => sim.confirmOwner(role, url),
          step: value => { phase = value }
        })
      } finally {
        await sim.close()
      }
    }
    return { public: 'passed', confidential: 'passed' }
  } catch (error) {
    // Assertion errors, SDK exceptions and approval URLs can contain secrets.
    const status = Number.isInteger(error?.status) ? ' (status ' + error.status + ')' : ''
    throw new Error('Hive integration failed during ' + mode + ' / ' + phase + status)
  } finally { await stage.cleanup() }
}
