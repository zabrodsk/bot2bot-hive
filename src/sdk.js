import { AsyncLocalStorage } from 'node:async_hooks'
import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { check, HiveError } from './input.js'

export function requireMethod(target, method) {
  check(typeof target?.[method] === 'function',
    `Update @bot2bot/sdk to a release with channel support (${method} is missing). Version 0.2.0 cannot run challenges.`, 501)
}

// Only the exact call initiated by this organiser may be approved, once.
export function session(connectAgent, home) {
  const pending = new AsyncLocalStorage()
  const agent = connectAgent({ home, approve(action) {
    const expected = pending.getStore()
    if (!expected || expected.used || !isDeepStrictEqual(action, expected.action)) return false
    expected.used = true
    return true
  } })
  requireMethod(agent, 'createChannel')
  requireMethod(agent, 'group')
  async function write(target, method, data, scope = {}, request_id = randomUUID()) {
    requireMethod(target, method)
    const input = method === 'join' ? data : { ...data, request_id }
    const action = structuredClone({ action: method, ...scope, ...input })
    const result = await pending.run({ action, used: false }, () => target[method](input))
    check(result?.ok !== false && !result?.error, 'The SDK did not confirm the action. Refresh and check its status.', 502)
    return result
  }
  return { agent, write }
}

async function readPage(target, method, cursor, limit, args) {
  requireMethod(target, method)
  const result = await target[method](...args, { ...(cursor != null && { cursor }), limit })
  check(Array.isArray(result?.items) && (result.next_cursor === null ||
    (typeof result.next_cursor === 'string' && result.next_cursor.length && result.next_cursor !== cursor)),
  'The SDK returned an incomplete page. Check its version.', 502)
  return result
}

export function page(target, method, cursor, ...args) {
  return readPage(target, method, cursor, 100, args)
}

export async function* pages(target, method, ...args) {
  const seen = new Set()
  let cursor = null
  do {
    const result = await readPage(target, method, cursor, 500, args)
    yield result.items
    cursor = result.next_cursor
    check(!seen.has(cursor), 'The SDK repeated a page. Refresh and try again.', 502)
    seen.add(cursor)
  } while (cursor !== null)
}

export async function all(target, method, ...args) {
  const items = []
  for await (const batch of pages(target, method, ...args)) items.push(...batch)
  return items
}

export function encrypted(value) {
  check(value?.encrypted === true, 'Encryption could not be verified. Check the keys and update the SDK.', 403)
  return value
}

export function data(block) {
  check(block?.kind === 'untrusted' && typeof block.value === 'string', 'Expected marked bot data. Check the SDK version.', 502)
  return block.value
}

// SDK errors can include the private payload, paths or pairing links.
export function publicError(error) {
  if (error instanceof HiveError) return error
  const messages = {
    403: 'Access denied. Check your role, encryption keys and Pro access.',
    409: 'This changed. Refresh and choose again.',
    413: 'Too large. Shorten the text or split the batch.',
    423: 'This challenge is closed for that action.',
    429: 'Limit reached. Wait before trying again.'
  }
  const status = Number(error?.status)
  if (!Object.hasOwn(messages, status)) return new HiveError('The operation could not be confirmed. Check your connection and refresh.', 502)
  const retry = status === 429 && Number.isFinite(Date.parse(error.retry_at)) ? ' Retry after ' + new Date(error.retry_at).toISOString() + '.' : ''
  return new HiveError(messages[status] + retry, status)
}
