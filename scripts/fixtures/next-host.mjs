import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

// Exercise the installed Desktop Next host with its own runtime and an isolated profile.
// Only the tested plugin is linked. No live profile, account, or user sessions are copied.
export async function startNext({ bridge, patch, env, token, log, onReady }) {
  const app = env.DSH_NEXT_DIR || join(env.LOCALAPPDATA, 'Programs', 'DSH NEXT')
  const runtime = join(app, 'resources', 'runtime', process.arch, 'primary-runtime')
  const archive = join(app, 'resources', 'app.asar')
  const { desktopVersion } = JSON.parse(await readFile(join(runtime, 'runtime.json'), 'utf8'))
  console.log('Testing DSH NEXT', desktopVersion)
  const profile = join(env.DSH_HOME, 'profiles', 'web')
  const plugin = '@yuxianglin/dsh-bridge-browser'
  await mkdir(join(profile, 'node_modules', '@yuxianglin'), { recursive: true })
  await writeFile(join(env.DSH_HOME, 'ext-bridge-token'), token, { flag: 'wx', mode: 0o600 })
  await symlink(bridge, join(profile, 'node_modules', plugin), 'junction')
  await writeFile(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dependencies: { [plugin]: 'link:' + bridge },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', plugin] }, desktopNextScheduleBundle: 2 },
  }))
  await writeFile(join(profile, 'cordis.yml'), '[]\n')
  await copyFile(patch, join(profile, 'cordis.patch.yml'))
  const child = spawn(join(app, 'DSH NEXT.exe'), [
    '--expose-internals', '--max-http-header-size=65536', join(archive, 'lib', 'host.js'),
    archive, profile, runtime,
  ], {
    cwd: profile, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      ...env, ELECTRON_RUN_AS_NODE: '1', DSH_NEXT_NATIVE_TOKEN: randomBytes(32).toString('base64url'),
      DSH_NEXT_PREFERENCES: JSON.stringify({ browserAccess: true, port: 0 }),
    },
  })
  child.on('message', message => {
    if (message.type === 'ready') {
      onReady(message.url)
      log('dsh web: ' + new URL(message.url).origin)
    }
    if (message.type === 'fatal') log(message.message + '\n' + message.diagnostic)
    if (message.type === 'log' && /browser-smoke|bridge-browser|Browser smoke probe/i.test(JSON.stringify(message))) log(JSON.stringify(message))
  })
  return child
}
