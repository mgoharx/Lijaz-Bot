import { access } from 'node:fs/promises'
import { join, resolve } from 'node:path'

async function exists(path) {
  try { await access(path); return true } catch { return false }
}

export async function chooseSessionPath({ projectDir, env = process.env, platform = process.platform, fileExists = exists }) {
  if (env.SESSION_PATH) return { path: resolve(env.SESSION_PATH), saved: await fileExists(join(resolve(env.SESSION_PATH), 'creds.json')) }
  const projectSession = join(projectDir, 'session')
  if (await fileExists(join(projectSession, 'creds.json'))) return { path: projectSession, saved: true }
  if (platform === 'win32' && env.LOCALAPPDATA) {
    const localSession = join(env.LOCALAPPDATA, 'LijazBot', 'session')
    return { path: localSession, saved: await fileExists(join(localSession, 'creds.json')) }
  }
  return { path: projectSession, saved: false }
}
