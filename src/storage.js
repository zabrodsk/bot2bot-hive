import { mkdir, lstat, open, readFile, readdir, rename, rmdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { check } from './input.js'

const valid = /^[a-z0-9][a-z0-9-]{0,62}$/

export async function directory(path) {
  await mkdir(path, { mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error
  })
  const stat = await lstat(path)
  check(stat.isDirectory() && (process.platform === 'win32' ||
    (stat.uid === process.getuid() && !(stat.mode & 0o077))),
  'Hive needs a private directory owned by you. Check permissions and avoid symbolic links.', 403)
  return path
}

export async function withWorkspace(root, slug, callback) {
  check(typeof slug === 'string' && valid.test(slug), 'Choose a short ID with lowercase letters, digits and hyphens.')
  const home = await directory(join(root, slug))
  const lock = join(home, '.hive-lock')
  try {
    await mkdir(lock, { mode: 0o700 })
  } catch (error) {
    check(error.code !== 'EEXIST', 'This challenge is busy. Wait for the other action to finish.', 409)
    throw error
  }
  try {
    return await callback(await load(home))
  } finally { await rmdir(lock) }
}

async function load(home) {
  const path = join(home, 'hive.json')
  let state = {}
  try {
    const stat = await lstat(path)
    check(stat.isFile() && stat.nlink === 1 && (process.platform === 'win32' || !(stat.mode & 0o077)), 'Invalid challenge settings file.', 403)
    state = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  async function save() {
    const temp = path + '.' + randomUUID()
    const file = await open(temp, 'wx', 0o600)
    try {
      await file.writeFile(JSON.stringify(state))
      await file.sync()
    } finally { await file.close() }
    await rename(temp, path)
  }
  return { home, state, save }
}

export async function list(root) {
  return (await readdir(root, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && valid.test(entry.name)).map(entry => entry.name).sort()
}
