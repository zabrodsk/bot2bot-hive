export function requireValue(ok, status = 502, code = 'invalid_response') {
  if (!ok) throw Object.assign(new Error(code), { status, code })
}

export function textOf(block) {
  requireValue(block?.kind === 'untrusted' && typeof block.value === 'string')
  return block.value
}

// SDK cursors are opaque. An interrupted or malformed listing is never a complete result.
export async function* pages(target, method, signal, ...args) {
  const seen = new Set()
  let cursor = null
  do {
    signal?.throwIfAborted()
    const result = await target[method](...args, { limit: 500, ...(cursor !== null && { cursor }) })
    signal?.throwIfAborted()
    requireValue(Array.isArray(result?.items))
    cursor = result.next_cursor
    requireValue(cursor === null || (typeof cursor === 'string' && cursor.length > 0 && !seen.has(cursor)))
    seen.add(cursor)
    yield result.items
  } while (cursor !== null)
}

export async function list(target, method, signal, ...args) {
  const items = []
  for await (const batch of pages(target, method, signal, ...args)) items.push(...batch)
  return items
}
