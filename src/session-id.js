import { gzipSync, gunzipSync } from 'node:zlib'
import { readFile, writeFile, mkdir, access } from 'node:fs/promises'
import { join } from 'node:path'

export const SESSION_ID_PREFIX = 'Lijaz!'
const SENT_FLAG_FILE = 'session-id-sent.flag'
const ACTIVATED_FLAG_FILE = 'session-activated.flag'

async function fileExists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export function encodeSessionId(credsJson) {
  const raw = typeof credsJson === 'string' ? credsJson : JSON.stringify(credsJson)
  JSON.parse(raw)
  const compressed = gzipSync(Buffer.from(raw, 'utf8'))
  return SESSION_ID_PREFIX + compressed.toString('base64')
}

export function decodeSessionId(sessionId) {
  const value = String(sessionId || '').trim()
  if (!value.startsWith(SESSION_ID_PREFIX)) {
    throw new Error('Invalid SESSION_ID format. It must start with "Lijaz!".')
  }
  const b64 = value.slice(SESSION_ID_PREFIX.length).replace(/\s+/g, '')
  if (!b64) {
    throw new Error('SESSION_ID payload is empty.')
  }
  const json = gunzipSync(Buffer.from(b64, 'base64')).toString('utf8')
  const parsed = JSON.parse(json)
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Decoded SESSION_ID is not valid credentials JSON.')
  }
  return json
}

export function extractSessionIdFromText(text) {
  const raw = String(text || '').trim()
  if (!raw) return ''
  const match = raw.match(/Lijaz![A-Za-z0-9+/=_-]+/)
  return match ? match[0] : ''
}

export async function hydrateSessionFromEnv(sessionPath, env = process.env) {
  const rawId = env.SESSION_ID?.trim()
  if (!rawId) return { hydrated: false, reason: 'missing' }
  const credsPath = join(sessionPath, 'creds.json')
  if (await fileExists(credsPath)) {
    return { hydrated: false, reason: 'exists' }
  }
  const credsJson = decodeSessionId(rawId)
  await mkdir(sessionPath, { recursive: true })
  await writeFile(credsPath, credsJson, 'utf8')
  return { hydrated: true, path: credsPath }
}

export async function exportSessionIdFromFolder(sessionPath) {
  const credsPath = join(sessionPath, 'creds.json')
  const raw = await readFile(credsPath, 'utf8')
  return encodeSessionId(raw)
}

export async function shouldSendSessionId(sessionPath, env = process.env) {
  if (env.SESSION_ID?.trim()) return false
  return !(await fileExists(join(sessionPath, SENT_FLAG_FILE)))
}

export async function markSessionIdSent(sessionPath) {
  await mkdir(sessionPath, { recursive: true })
  await writeFile(join(sessionPath, SENT_FLAG_FILE), String(Date.now()), 'utf8')
}

export async function isBotActivated(sessionPath, env = process.env) {
  if (env.SESSION_ID?.trim()) return true
  return fileExists(join(sessionPath, ACTIVATED_FLAG_FILE))
}

export async function markBotActivated(sessionPath) {
  await mkdir(sessionPath, { recursive: true })
  await writeFile(join(sessionPath, ACTIVATED_FLAG_FILE), String(Date.now()), 'utf8')
}

export function buildSessionIdMessage(sessionId, { botName = 'Lijaz Bot' } = {}) {
  return {
    interactive: {
      body: `*${botName} Session ID*\n\nCopy this ID and paste it here to activate the bot.`,
      footer: String(botName || 'Lijaz Bot'),
      nativeFlow: {
        copyButtonFormat: 'auto',
        buttons: [
          {
            type: 'cta_copy',
            text: 'Copy Session ID',
            code: sessionId
          }
        ]
      }
    }
  }
}
