import { execFileSync } from 'node:child_process'
import { copyFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = fileURLToPath(new URL('../', import.meta.url))

// Install the exact local SDK for both consumers. A simulator prerelease
// otherwise falls outside the range of stable versions in Hive's manifest.
export async function prepare(archive) {
  const sdk = await realpath(archive)
  const root = await mkdtemp(join(await realpath(tmpdir()), 'hive-integration-'))
  const cleanup = () => rm(root, { force: true, recursive: true })
  const env = {
    PATH: process.env.PATH, HOME: root, TMPDIR: root,
    npm_config_cache: join(root, 'cache'), npm_config_update_notifier: 'false',
    npm_config_offline: 'true', npm_config_ignore_scripts: 'true'
  }
  function npm(cwd, args) {
    return execFileSync('npm', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 })
  }
  try {
    const [pack] = JSON.parse(npm(repository, ['pack', '--json', '--pack-destination', root]))
    if (pack.files.some(entry => entry.path.startsWith('integration/'))) throw new Error('Integration code in npm pack')
    await copyFile(sdk, join(root, 'sdk.tgz'))
    const local = 'file:./sdk.tgz'
    await writeFile(join(root, 'package.json'), JSON.stringify({
      private: true,
      dependencies: { '@bot2bot/hive': 'file:./' + pack.filename, '@bot2bot/sdk': local },
      overrides: { '@bot2bot/sdk': local }
    }))
    npm(root, ['install', '--no-audit', '--no-fund', '--no-save', '--offline', '--ignore-scripts'])
    for (const file of ['scenario.mjs', 'run.mjs', 'organiser.mjs']) {
      await copyFile(new URL(file, import.meta.url), join(root, file))
    }
    return { root, cleanup }
  } catch {
    await cleanup()
    throw new Error('Could not stage local Hive and SDK archives offline.')
  }
}
