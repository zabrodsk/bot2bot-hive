import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { check } from './input.js'
import { publicError } from './sdk.js'

const assets = new Map([
  ['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
  ['/templates.js', ['templates.js', 'text/javascript']], ['/style.css', ['style.css', 'text/css']]
])

async function body(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    check(size <= 1024 * 1024, 'Form too large. Split the batch.', 413)
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()) }
  catch { check(false, 'Invalid JSON.') }
}

export async function startServer(hive, port = 0) {
  check(Number.isInteger(port) && port >= 0 && port <= 65535, 'Use a numeric loopback port.')
  const token = randomBytes(32).toString('base64url')
  const server = createServer({ requestTimeout: 15000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    try {
      check(req.headers.host === host, 'Invalid host.', 403)
      const asset = assets.get(req.url)
      if (req.method === 'GET' && asset) {
        const content = await readFile(new URL('../web/' + asset[0], import.meta.url))
        res.setHeader('Content-Type', asset[1] + '; charset=utf-8')
        return res.end(content)
      }
      check(req.url === '/api' && req.method === 'POST', 'Not found.', 404)
      check(req.headers.origin === origin && req.headers.authorization === 'Bearer ' + token &&
        req.headers['content-type'] === 'application/json', 'Open the private address from your Hive terminal.', 403)
      const { action, slug, input } = await body(req)
      const result = action === 'list' ? await hive.list() : await hive.run(slug, action, input)
      res.end(JSON.stringify({ result: result ?? null }))
    } catch (error) {
      const safe = publicError(error)
      res.statusCode = safe.status
      res.end(JSON.stringify({ error: safe.message }))
    }
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Hive needs a loopback port.')
  const host = '127.0.0.1:' + address.port
  const origin = 'http://' + host
  return { url: origin + '/#' + token, close: () => new Promise(resolve => server.close(resolve)) }
}
