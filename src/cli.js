#!/usr/bin/env node
import { createHive, startServer } from './index.js'

if (process.argv.length > 2) {
  console.log('Usage: hive\nStarts a private local organiser page. Press Ctrl+C to quit.')
  if (!['--help', '-h'].includes(process.argv[2])) process.exitCode = 1
} else {
  process.umask(0o077)
  const server = await startServer(createHive())
  console.log('Open this private address in your browser. Keep the link to yourself.\n' + server.url)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
}
