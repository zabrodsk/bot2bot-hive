import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { connectAgent } from '@bot2bot/sdk'
import { scenario } from './scenario.mjs'

const resolve = createRequire(import.meta.url).resolve
const hiveResolve = createRequire(resolve('@bot2bot/hive')).resolve

export async function preflight(root) {
  const sdk = await realpath(resolve('@bot2bot/sdk'))
  assert.equal(await realpath(hiveResolve('@bot2bot/sdk')), sdk)
  assert.ok(sdk.startsWith(join(root, 'node_modules') + sep))
  const agent = connectAgent({ home: join(root, 'unused'), approve: () => false })
  for (const method of [agent.joinChannel, agent.createChannel, agent.group]) assert.equal(typeof method, 'function')
  const group = agent.group('1')
  for (const method of [group.readGroupInfo, group.acceptJoinRequest, group.file('1').listUnitVersions]) {
    assert.equal(typeof method, 'function')
  }
}

export async function validate(root, relay, homes, count = 3) {
  const url = new URL(relay)
  assert.equal(url.origin, relay)
  assert.equal(url.protocol, 'http:')
  assert.equal(url.hostname, '127.0.0.1')
  assert.ok(Number(url.port) > 0)
  assert.equal(homes.length, count)
  const paths = []
  for (const home of homes) {
    assert.ok(isAbsolute(home))
    const path = await realpath(home)
    const rel = relative(root, path)
    assert.ok(rel && !isAbsolute(rel) && !rel.startsWith('..'))
    const stat = await lstat(home)
    assert.ok(stat.isDirectory() && !(stat.mode & 0o077))
    assert.ok(!paths.some(other => other === path || path.startsWith(other + sep) || other.startsWith(path + sep)))
    paths.push(path)
  }
  return paths
}

export async function run({ root, mode, relay, homes, confirmOwner, step }) {
  const paths = await validate(root, relay, homes)
  await scenario({ mode, relay, homes: paths, confirmOwner, step })
}
