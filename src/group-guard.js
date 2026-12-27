import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { unwrapFullMessage } from './anti-delete.js'
import { extractContextInfo } from './general-tools.js'

const DEFAULT_GROUP_SETTINGS_FILE = fileURLToPath(new URL('../group-settings.json', import.meta.url))

export const GUARD_RULES = [
  'antistatusmention',
  'antilink',
  'antisticker',
  'antivideo',
  'antichannelspost'
]

export const RULE_LABELS = {
  antistatusmention: 'Status Mention',
  antilink: 'Link',
  antisticker: 'Sticker',
  antivideo: 'Video',
  antichannelspost: 'Channel Post'
}

const DEFAULT_RULE = {
  enabled: false,
  action: 'delete',
  warnLimit: 3
}

const DEFAULT_WELCOME = {
  enabled: false,
  text: 'Welcome to *{group}*, {user}!'
}

const LINK_REGEX = /(?:https?:\/\/|www\.)\S+|(?:chat\.whatsapp\.com|whatsapp\.com\/channel|wa\.me|t\.me|bit\.ly)\/\S+|\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|net|org|io|me|gg|pk|in|co|info|xyz|app|link|tv|ly|shop|site|online)\b(?:\/\S*)?/i

function normalizeJidKey(raw) {
  if (!raw) return ''
  const str = String(raw).trim()
  const userPart = str.split('@')[0].split(':')[0]
  return str.endsWith('@lid') ? `${userPart}@lid` : userPart.replace(/\D/g, '') || userPart
}

function defaultGroupData() {
  const rules = {}
  for (const name of GUARD_RULES) rules[name] = { ...DEFAULT_RULE }
  return {
    rules,
    warnings: {},
    welcome: { ...DEFAULT_WELCOME }
  }
}

export function createGroupGuardStore(filePath = DEFAULT_GROUP_SETTINGS_FILE) {
  function loadAll() {
    try {
      if (!existsSync(filePath)) return {}
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  function saveAll(data) {
    writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8')
  }

  function ensureGroup(data, groupJid) {
    if (!data[groupJid] || typeof data[groupJid] !== 'object') {
      data[groupJid] = defaultGroupData()
    }
    const g = data[groupJid]
    if (!g.rules || typeof g.rules !== 'object') g.rules = {}
    for (const name of GUARD_RULES) {
      const r = g.rules[name] || {}
      g.rules[name] = {
        enabled: Boolean(r.enabled),
        action: ['delete', 'kick', 'warn'].includes(r.action) ? r.action : 'delete',
        warnLimit: Number.isInteger(r.warnLimit) && r.warnLimit >= 1 && r.warnLimit <= 10 ? r.warnLimit : 3
      }
    }
    if (!g.warnings || typeof g.warnings !== 'object') g.warnings = {}
    if (!g.welcome || typeof g.welcome !== 'object') {
      g.welcome = { ...DEFAULT_WELCOME }
    } else {
      g.welcome = {
        enabled: Boolean(g.welcome.enabled),
        text: typeof g.welcome.text === 'string' && g.welcome.text.trim()
          ? g.welcome.text
          : DEFAULT_WELCOME.text
      }
    }
    return g
  }

  return {
    getGroup(groupJid) {
      const data = loadAll()
      return ensureGroup(data, groupJid)
    },
    getRule(groupJid, ruleName) {
      const g = this.getGroup(groupJid)
      return g.rules[ruleName] || { ...DEFAULT_RULE }
    },
    updateRule(groupJid, ruleName, patch = {}) {
      const data = loadAll()
      const g = ensureGroup(data, groupJid)
      const current = g.rules[ruleName] || { ...DEFAULT_RULE }
      const next = {
        enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
        action: ['delete', 'kick', 'warn'].includes(patch.action) ? patch.action : current.action,
        warnLimit: Number.isInteger(patch.warnLimit) && patch.warnLimit >= 1 && patch.warnLimit <= 10
          ? patch.warnLimit
          : current.warnLimit
      }
      g.rules[ruleName] = next
      saveAll(data)
      return next
    },
    addWarning(groupJid, userJid) {
      const data = loadAll()
      const g = ensureGroup(data, groupJid)
      const key = normalizeJidKey(userJid)
      if (!key) return 0
      g.warnings[key] = (Number(g.warnings[key]) || 0) + 1
      saveAll(data)
      return g.warnings[key]
    },
    resetWarning(groupJid, userJid) {
      const data = loadAll()
      const g = ensureGroup(data, groupJid)
      const key = normalizeJidKey(userJid)
      const had = Boolean(key && g.warnings[key])
      if (had) delete g.warnings[key]
      saveAll(data)
      return had
    },
    resetAllWarnings(groupJid) {
      const data = loadAll()
      const g = ensureGroup(data, groupJid)
      const count = Object.keys(g.warnings).length
      g.warnings = {}
      saveAll(data)
      return count
    },
    getWarningCount(groupJid, userJid) {
      const g = this.getGroup(groupJid)
      const key = normalizeJidKey(userJid)
      return Number(g.warnings[key]) || 0
    },
    setWelcome(groupJid, patch = {}) {
      const data = loadAll()
      const g = ensureGroup(data, groupJid)
      g.welcome = {
        enabled: typeof patch.enabled === 'boolean' ? patch.enabled : g.welcome.enabled,
        text: typeof patch.text === 'string' && patch.text.trim() ? patch.text.trim() : g.welcome.text
      }
      saveAll(data)
      return g.welcome
    },
    getWelcome(groupJid) {
      return this.getGroup(groupJid).welcome
    }
  }
}

export function extractMessageText(content) {
  return (
    content?.conversation ||
    content?.extendedTextMessage?.text ||
    content?.imageMessage?.caption ||
    content?.videoMessage?.caption ||
    content?.documentMessage?.caption ||
    ''
  )
}

export function detectGroupViolations(rawMessage, unwrappedContent) {
  const content = unwrappedContent || unwrapFullMessage(rawMessage?.message)
  const raw = rawMessage?.message || {}
  const ctx = extractContextInfo(rawMessage)
  const hits = []

  // 1. Group Status Mention
  if (
    raw.groupStatusMentionMessage ||
    raw.groupStatusMessage ||
    raw.groupStatusMessageV2 ||
    content.groupStatusMentionMessage ||
    content.groupStatusMessage ||
    content.groupStatusMessageV2 ||
    raw.ephemeralMessage?.message?.groupStatusMentionMessage ||
    raw.ephemeralMessage?.message?.groupStatusMessageV2 ||
    ctx?.isGroupStatusMention
  ) {
    hits.push('antistatusmention')
  }

  // 2. Link / URL
  const text = extractMessageText(content)
  if (text && LINK_REGEX.test(text)) {
    hits.push('antilink')
  }

  // 3. Sticker
  if (content.stickerMessage) {
    hits.push('antisticker')
  }

  // 4. Video / Video note / Video document
  if (
    content.videoMessage ||
    content.ptvMessage ||
    content.documentMessage?.mimetype?.startsWith('video/')
  ) {
    hits.push('antivideo')
  }

  // 5. Forwarded WhatsApp Channel Post (View channel)
  if (ctx?.forwardedNewsletterMessageInfo?.newsletterJid) {
    hits.push('antichannelspost')
  }

  return hits
}

export function isGroupAdmin(metadata, participantJid, participantAltJid) {
  const participants = Array.isArray(metadata?.participants) ? metadata.participants : []
  const targets = new Set(
    [participantJid, participantAltJid]
      .filter(Boolean)
      .map(j => String(j).split('@')[0].split(':')[0])
  )
  if (!targets.size) return false
  return participants.some(p => {
    if (p.admin !== 'admin' && p.admin !== 'superadmin') return false
    const ids = [p.id, p.phoneNumber, p.lid].filter(Boolean).map(j => String(j).split('@')[0].split(':')[0])
    return ids.some(id => targets.has(id))
  })
}

export function createGroupGuard({ store = createGroupGuardStore(), cacheMs = 30_000, now = Date.now } = {}) {
  const metaCache = new Map()

  async function getMetadata(sock, groupJid) {
    const cached = metaCache.get(groupJid)
    if (cached && now() - cached.at < cacheMs) return cached.meta
    const meta = await sock.groupMetadata(groupJid)
    metaCache.set(groupJid, { meta, at: now() })
    return meta
  }

  async function enforce({ sock, message, content, sendNotice }) {
    const groupJid = message?.key?.remoteJid
    if (!groupJid || !groupJid.endsWith('@g.us')) return null
    if (message?.key?.fromMe) return null

    const group = store.getGroup(groupJid)
    const activeRules = GUARD_RULES.filter(r => group.rules[r]?.enabled)
    if (!activeRules.length) return null

    const hits = detectGroupViolations(message, content).filter(r => group.rules[r]?.enabled)
    if (!hits.length) return null

    const senderJid = message.key.participant || ''
    const senderAlt = message.key.participantAlt || ''
    let meta = null
    try {
      meta = await getMetadata(sock, groupJid)
    } catch { /* proceed safely */ }

    if (meta && isGroupAdmin(meta, senderJid, senderAlt)) return null

    const matchedRule = hits[0]
    const rule = group.rules[matchedRule]
    const label = RULE_LABELS[matchedRule] || matchedRule
    const mentionJid = senderAlt && senderAlt.endsWith('@s.whatsapp.net')
      ? senderAlt.split(':')[0].replace(/@.*/, '@s.whatsapp.net')
      : senderJid
    const userLabel = mentionJid ? `@${mentionJid.split('@')[0].split(':')[0]}` : 'Member'

    // Delete offending message first
    try {
      await sock.sendMessage(groupJid, { delete: message.key })
    } catch { /* bot might not be admin */ }

    if (rule.action === 'kick') {
      let kicked = false
      try {
        if (senderJid) {
          await sock.groupParticipantsUpdate(groupJid, [senderJid], 'remove')
          kicked = true
        }
      } catch { /* bot might not be admin */ }
      if (sendNotice) {
        const text = kicked
          ? `*Action :* Message Deleted & Kicked\n*Reason :* ${label} not allowed\n*User :* ${userLabel}`
          : `*Action :* Message Deleted\n*Reason :* ${label} not allowed\n*User :* ${userLabel}\n*Note :* Give bot admin permission to kick.`
        await sendNotice(groupJid, { text, mentions: mentionJid ? [mentionJid] : undefined })
      }
      return { rule: matchedRule, action: 'kick', kicked }
    }

    if (rule.action === 'warn') {
      const count = store.addWarning(groupJid, mentionJid || senderJid)
      if (count >= rule.warnLimit) {
        store.resetWarning(groupJid, mentionJid || senderJid)
        let kicked = false
        try {
          if (senderJid) {
            await sock.groupParticipantsUpdate(groupJid, [senderJid], 'remove')
            kicked = true
          }
        } catch { /* bot might not be admin */ }
        if (sendNotice) {
          const text = kicked
            ? `*Action :* Warn Limit Reached (${count}/${rule.warnLimit}) — Kicked\n*Reason :* ${label} not allowed\n*User :* ${userLabel}`
            : `*Action :* Warn Limit Reached (${count}/${rule.warnLimit})\n*Reason :* ${label} not allowed\n*User :* ${userLabel}\n*Note :* Give bot admin permission to kick.`
          await sendNotice(groupJid, { text, mentions: mentionJid ? [mentionJid] : undefined })
        }
        return { rule: matchedRule, action: 'warn-kick', count, kicked }
      }
      if (sendNotice) {
        await sendNotice(groupJid, {
          text: `*Action :* Message Deleted & Warned\n*Reason :* ${label} not allowed\n*User :* ${userLabel}\n*Warnings :* ${count}/${rule.warnLimit}`,
          mentions: mentionJid ? [mentionJid] : undefined
        })
      }
      return { rule: matchedRule, action: 'warn', count }
    }

    // Default: delete only
    if (sendNotice) {
      await sendNotice(groupJid, {
        text: `*Action :* Message Deleted\n*Reason :* ${label} not allowed\n*User :* ${userLabel}`,
        mentions: mentionJid ? [mentionJid] : undefined
      })
    }
    return { rule: matchedRule, action: 'delete' }
  }

  return {
    store,
    getMetadata,
    enforce
  }
}
