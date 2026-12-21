import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { startServer } from '../src/index.js'
import { publicError } from '../src/sdk.js'

test('loopback API requires the exact host, origin, credential and JSON type', async t => {
  let visits = 0
  const server = await startServer({
    list() { visits++; return ['sandbox'] },
    run() { throw new Error('confidential words') }
  })
  t.after(server.close)
  const { origin, hostname, hash } = new URL(server.url)
  assert.equal(hostname, '127.0.0.1')
  const page = await fetch(origin)
  assert.equal(page.headers.get('Cache-Control'), 'no-store')
  assert.match(page.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/)
  assert.ok(!(await page.text()).includes(hash.slice(1)))
  const headers = { origin, authorization: 'Bearer ' + hash.slice(1), 'content-type': 'application/json' }
  const api = (changes = {}, body = '{"action":"list"}') =>
    fetch(origin + '/api', { method: 'POST', headers: { ...headers, ...changes }, body })
  for (const change of [{ origin: 'https://example.invalid' }, { origin: 'null' },
    { authorization: '' }, { 'content-type': 'text/plain' }]) assert.equal((await api(change)).status, 403)
  const status = await new Promise((resolve, reject) => {
    const req = request(origin + '/api', { method: 'POST', headers: { ...headers, host: 'attacker.invalid' } },
      res => { res.resume(); resolve(res.statusCode) })
    req.on('error', reject)
    req.end('{"action":"list"}')
  })
  assert.equal(status, 403)
  assert.equal(visits, 0)
  assert.equal((await fetch(origin + '/api')).status, 404)
  assert.equal((await fetch(origin + '/hive.json')).status, 404)
  assert.equal((await api({}, '{')).status, 400)
  assert.equal((await api({}, 'x'.repeat(1024 * 1024 + 1))).status, 413)
  assert.deepEqual(await (await api()).json(), { result: ['sandbox'] })
  assert.equal(visits, 1)
  const failure = await api({}, '{"action":"open"}')
  assert.equal(failure.status, 502)
  assert.doesNotMatch(await failure.text(), /confidential words/)
})

test('SDK errors give actionable instructions without leaking payloads', () => {
  for (const status of [403, 409, 413, 423, 429]) {
    const result = publicError({ status, message: 'do not echo', retry_at: '2030-01-01T10:00:00Z' })
    assert.equal(result.status, status)
    assert.doesNotMatch(result.message, /do not echo/)
    if (status === 429) assert.match(result.message, /2030-01-01/)
  }
})

test('the server never accepts paths or host options in place of a local port', async () => {
  for (const invalid of ['socket', -1, 65536, { port: 0, host: '0.0.0.0' }]) {
    await assert.rejects(startServer({}, invalid), /loopback port/)
  }
})
