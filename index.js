import makeWASocket, { Browsers, DisconnectReason, useMultiFileAuthState, downloadMediaMessage, generateMessageIDV2 } from '@whiskeysockets/baileys'
import pino from 'pino'
import qr from 'qrcode-terminal'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { dirname, join } from 'node:path'
import { commands, getText, callBlockStore, groupGuardStore, antiEditStore, scheduleManager, botModeStore } from './src/commands.js'
import { createMessageRunner } from './src/message-runner.js'
import { unwrapMessage, isRecentOwnAppend, createBotSender } from './src/message-routing.js'
import { chooseSessionPath } from './src/session-location.js'
import { styleOutgoing } from './src/chat-style.js'
import { createChannelDecorator } from './src/channel-link.js'
import { classifyDisconnect, createRateLimiter, humanTyping } from './src/safety.js'
import { createAntiDelete } from './src/anti-delete.js'
import { createGroupGuard } from './src/group-guard.js'
import { createWebPanelServer } from './src/web-panel.js'
import {
  decodeSessionId,
  extractSessionIdFromText,
  hydrateSessionFromEnv,
  exportSessionIdFromFolder,
  shouldSendSessionId,
  markSessionIdSent,
  isBotActivated,
  markBotActivated,
  buildSessionIdMessage
} from './src/session-id.js'

const config = JSON.parse(await readFile(new URL('./config.json', import.meta.url), 'utf8'))
const session = await chooseSessionPath({ projectDir: dirname(fileURLToPath(import.meta.url)) })
const sessionPath = session.path
let sessionSaved = session.saved
if (!sessionSaved) {
  try {
    const hydrated = await hydrateSessionFromEnv(sessionPath)
    if (hydrated.hydrated) {
      sessionSaved = true
      console.log('Session loaded from SESSION_ID environment variable.')
    }
  } catch (err) {
    console.error('Invalid SESSION_ID:', err?.message || err)
  }
}
let botActivated = await isBotActivated(sessionPath)
console.log(sessionSaved ? 'Saved session found. Connecting first.' : 'No saved session found. Linking may be needed.')
console.log('Session folder: ' + sessionPath)
if (!botActivated) console.log('Bot is waiting for Session ID activation. Paste your Session ID in WhatsApp or the Web Panel.')
const startedAt = Date.now()
const logger = pino({ level: 'silent' })
let reconnectTimer
let activeSock = null
let tempLinkSock = null
let tempLinkDir = null
let connected = false
let bootMessageSent = false
let retryDelay = 5000
const hasWebPanel = Boolean(process.env.PORT || process.env.LOCAL_WEB === 'true')
const logSubscribers = new Set()
const recentLogs = []

function pushLog(message) {
  const line = `[${new Date().toLocaleTimeString('en-GB', { hour12: false })}] ${message}`
  console.log(message)
  recentLogs.push(line)
  if (recentLogs.length > 40) recentLogs.shift()
  for (const send of logSubscribers) {
    try { send(line) } catch { /* ignore closed client */ }
  }
}

const runner = createMessageRunner()
const botSender = createBotSender(generateMessageIDV2)
const decorateChannel = createChannelDecorator()
const rateLimiter = createRateLimiter({ userCooldownMs: 3000, maxPerMinute: 20 })
const antiDelete = createAntiDelete({
  startedAt,
  timezone: config.timezone || 'Asia/Karachi',
  logger,
  downloadMedia: downloadMediaMessage,
  isBotMessage: id => botSender.isBotMessage(id),
  isAntiEditEnabled: () => antiEditStore.isEnabled(),
  sendToSelf: async (sock, jid, content, kind) => {
    const payload = kind === 'viewonce'
      ? await decorateChannel(content, { sock, config, command: 'viewonce' })
      : content
    return botSender.send(sock, jid, payload)
  }
})
const groupGuard = createGroupGuard({ store: groupGuardStore })

function debug(message) {
  if (config.debugMessages !== false) pushLog('[Messages] ' + message)
}

function scheduleReconnect(delay = retryDelay) {
  clearTimeout(reconnectTimer)
  reconnectTimer = setTimeout(() => connect().catch(error => {
    reportError(error)
    scheduleReconnect()
  }), delay)
  retryDelay = Math.min(retryDelay * 2, 60000)
}

async function cleanupTempLink() {
  if (tempLinkSock) {
    try { tempLinkSock.end(undefined) } catch {}
    tempLinkSock = null
  }
  if (tempLinkDir) {
    const dir = tempLinkDir
    tempLinkDir = null
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

async function startTempLink({ mode, number }) {
  await cleanupTempLink()
  const dir = join(tmpdir(), `lijaz-link-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  await mkdir(dir, { recursive: true })
  tempLinkDir = dir
  const { state, saveCreds } = await useMultiFileAuthState(dir)

  return new Promise((resolve, reject) => {
    let settled = false
    let finished = false
    let pairRequested = false
    let reconnects = 0
    const browser = mode === 'pair' ? ['Windows', 'Chrome', '124.0.0.0'] : Browsers.android('13')

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        finished = true
        cleanupTempLink().catch(() => {})
        reject(new Error('Timed out waiting for WhatsApp response.'))
      }
    }, 45000)

    const doneResolve = (val) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve(val)
      }
    }
    const doneReject = (err) => {
      if (!settled) {
        settled = true
        finished = true
        clearTimeout(timer)
        cleanupTempLink().catch(() => {})
        reject(err)
      }
    }

    const openLinkSocket = () => {
      if (finished || tempLinkDir !== dir) return
      const sock = makeWASocket({
        auth: state,
        logger,
        browser,
        markOnlineOnConnect: false,
        syncFullHistory: false
      })
      tempLinkSock = sock
      sock.ev.on('creds.update', saveCreds)

      sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr: qrStr }) => {
        if (finished || tempLinkDir !== dir || tempLinkSock !== sock) return
        if (qrStr && !settled) {
          if (mode === 'qr') {
            pushLog('QR code ready on Web Panel. Scan with WhatsApp > Linked devices.')
            doneResolve(qrStr)
          } else if (mode === 'pair' && !pairRequested) {
            pairRequested = true
            try {
              const code = await sock.requestPairingCode(number)
              pushLog('Pairing code generated for ' + number)
              doneResolve(code)
            } catch (err) {
              pushLog('Pairing code error: ' + (err?.message || 'failed'))
              doneReject(new Error('Pairing code unavailable. Try the QR Code tab instead.'))
            }
          }
        }
        if (connection === 'open') {
          finished = true
          pushLog('Linked! Generating and sending Session ID to your WhatsApp inbox...')
          setTimeout(async () => {
            try {
              const myNumber = sock.user?.id?.split('@')[0]?.split(':')[0]
              if (!myNumber) throw new Error('Could not detect WhatsApp number.')
              const myJid = myNumber + '@s.whatsapp.net'
              const sessionId = await exportSessionIdFromFolder(dir)
              const copyMsg = buildSessionIdMessage(sessionId, { botName: config.botName })
              try {
                await sock.sendMessage(myJid, copyMsg)
              } catch {
                await sock.sendMessage(myJid, styleOutgoing(
                  '*Status :* Linked Successfully\n*Usage :* Copy this Session ID and paste it in the Deploy tab.\n\n' + sessionId,
                  { botName: config.botName, title: 'Session ID' }
                ))
              }
              pushLog('Session ID sent to WhatsApp inbox! Copy it & paste in the Deploy tab.')
            } catch (err) {
              pushLog('Failed to send Session ID: ' + (err?.message || 'Unknown error'))
            } finally {
              setTimeout(() => cleanupTempLink().catch(() => {}), 3000)
            }
          }, 2000)
        }
        if (connection === 'close') {
          const status = lastDisconnect?.error?.output?.statusCode
          if (!settled) {
            doneReject(new Error('WhatsApp closed the link attempt (code ' + (status || 'unknown') + ').'))
            return
          }
          if (status === DisconnectReason.restartRequired || status === 515) {
            pushLog('Completing login handshake...')
            setTimeout(openLinkSocket, 500)
            return
          }
          const info = classifyDisconnect(status)
          if (info.shouldReconnect && reconnects < 5) {
            reconnects += 1
            pushLog('Reconnecting link session (' + reconnects + '/5)...')
            setTimeout(openLinkSocket, 1500)
            return
          }
          pushLog('Link session closed (code ' + (status || 'unknown') + ').')
          finished = true
          cleanupTempLink().catch(() => {})
        }
      })
    }

    openLinkSocket()
  })
}

async function deploySessionFromWeb(rawText) {
  const sessionId = extractSessionIdFromText(String(rawText || '').trim())
  if (!sessionId) {
    return { success: false, error: 'Invalid Session ID. It must start with Lijaz!' }
  }
  let credsJson
  try {
    credsJson = decodeSessionId(sessionId)
  } catch (err) {
    return { success: false, error: err?.message || 'Could not decode Session ID.' }
  }

  await cleanupTempLink()
  clearTimeout(reconnectTimer)
  if (activeSock) {
    try { activeSock.end(undefined) } catch {}
    activeSock = null
  }
  connected = false

  await rm(sessionPath, { recursive: true, force: true }).catch(() => {})
  await mkdir(sessionPath, { recursive: true })
  await writeFile(join(sessionPath, 'creds.json'), credsJson, 'utf8')
  await markSessionIdSent(sessionPath)
  await markBotActivated(sessionPath)
  sessionSaved = true
  botActivated = true
  bootMessageSent = false
  retryDelay = 5000
  pushLog('Session ID deployed! Connecting ' + config.botName + '...')
  connect().catch(error => {
    reportError(error)
    scheduleReconnect()
  })
  return { success: true, message: 'Session ID accepted! Bot is connecting now.' }
}

// Render uses PORT to discover the web service.
if (hasWebPanel) {
  const port = Number(process.env.PORT || 3000)
  createWebPanelServer({
    port,
    botName: config.botName,
    getStatus: () => ({
      connected,
      activated: botActivated,
      uptimeMin: Math.floor((Date.now() - startedAt) / 60000),
      commands: new Set(commands.values()).size
    }),
    requestPairingCode: (number) => startTempLink({ mode: 'pair', number }),
    requestQrCode: () => startTempLink({ mode: 'qr' }),
    deploySessionId: deploySessionFromWeb,
    subscribeLogs: (send) => {
      for (const line of recentLogs) send(line)
      logSubscribers.add(send)
      return () => logSubscribers.delete(send)
    }
  })
}

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(sessionPath)
  const sock = makeWASocket({
    auth: state,
    logger,
    browser: process.env.PAIRING_NUMBER?.trim() ? ['Windows', 'Chrome', '124.0.0.0'] : Browsers.android('13'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    getMessage: async (key) => antiDelete.getMessage(key?.remoteJid, key?.id)?.message
  })
  activeSock = sock
  let pairingRequested = false
  sock.ev.on('creds.update', saveCreds)
  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr: code }) => {
    if (sock !== activeSock) return
    if (code) {
      if (hasWebPanel) {
        pushLog('No active session yet. Open the Web Panel to link via Phone Code, QR Code, or Deploy Session ID.')
        return
      }
      const number = (process.env.PAIRING_NUMBER || '').replace(/\D/g, '')
      if (number && !/^\d{7,15}$/.test(number)) {
        pushLog('Invalid pairing number. Use country code and digits. Showing QR instead.')
        qr.generate(code, { small: true })
      } else if (number && !state.creds.registered) {
        if (!pairingRequested) {
          pairingRequested = true
          sock.requestPairingCode(number).then(pairingCode => {
            pushLog('WhatsApp > Linked devices > Link with phone number. Pairing code: ' + pairingCode)
          }).catch(error => {
            reportError(error)
            pushLog('Pairing code unavailable. Scan the QR instead.')
            qr.generate(code, { small: true })
          })
        }
      } else {
        pushLog('WhatsApp > Linked devices > Link a device, then scan the QR code.')
        qr.generate(code, { small: true })
      }
    }
    if (connection === 'open') {
      connected = true
      retryDelay = 5000
      pushLog(config.botName + ' connected.')
      scheduleManager.setSender(async (targetJid, text) => {
        if (!activeSock) throw new Error('Bot not connected')
        await botSender.send(activeSock, targetJid, { text })
      })
      scheduleManager.armAll()
      setTimeout(async () => {
        try {
          const myNumber = sock.user?.id?.split('@')[0]?.split(':')[0]
          if (!myNumber) return
          const myJid = myNumber + '@s.whatsapp.net'

          if (botActivated && !bootMessageSent) {
            const bootText =
              `❖ ── ✦ 𝐁𝐎𝐓 𝐀𝐂𝐓𝐈𝐕𝐄 ✦ ── ❖\n\n` +
              `✨ *${config.botName} is successfully connected and Online!*\n\n` +
              `👑 *Owner:* ${config.ownerName || 'Lijaz'}\n` +
              `🟢 *Status:* Active\n\n` +
              `📝 *Description:* This is an advanced WhatsApp bot made by Muhammad Lijaz.\n` +
              `╰━━━━━━━━━━━━┈⊷`
            const formattedBoot = { text: bootText }
            let styledBoot = await decorateChannel(formattedBoot, { sock, config, command: 'boot' })
            if (!styledBoot?.contextInfo?.forwardedNewsletterMessageInfo) {
              await new Promise(r => setTimeout(r, 2000))
              styledBoot = await decorateChannel(formattedBoot, { sock, config, command: 'boot' })
            }
            let lastBootErr = null
            for (let attempt = 1; attempt <= 3; attempt++) {
              try {
                await botSender.send(sock, myJid, styledBoot)
                bootMessageSent = true
                lastBootErr = null
                pushLog(styledBoot?.contextInfo?.forwardedNewsletterMessageInfo
                  ? 'Bot active notice sent.'
                  : 'Bot active notice sent (no channel banner).')
                break
              } catch (bootErr) {
                lastBootErr = bootErr
                const msg = String(bootErr?.message || bootErr)
                if (attempt < 3 && /encryption/i.test(msg)) {
                  pushLog(`Waiting for WhatsApp encryption keys (retry ${attempt}/2)...`)
                  await new Promise(r => setTimeout(r, attempt === 1 ? 5000 : 8000))
                  continue
                }
                break
              }
            }
            if (lastBootErr) throw lastBootErr
          }

          if (!(await shouldSendSessionId(sessionPath))) return
          const sessionId = await exportSessionIdFromFolder(sessionPath)
          const copyMsg = buildSessionIdMessage(sessionId, { botName: config.botName })
          try {
            await botSender.send(sock, myJid, copyMsg)
          } catch {
            await botSender.send(sock, myJid, styleOutgoing(
              '*Status :* Connected Successfully\n*Usage :* Set env var SESSION_ID to deploy\n*Warning :* Keep this private.\n\n' + sessionId,
              { botName: config.botName, title: 'Session ID' }
            ))
          }
          await markSessionIdSent(sessionPath)
          pushLog('Session ID sent to your WhatsApp Inbox ("You" chat) with Copy button.')
        } catch (err) {
          reportError(err)
        }
      }, 2500)
    }
    if (connection === 'close') {
      connected = false
      const status = lastDisconnect?.error?.output?.statusCode
      const info = classifyDisconnect(status)
      if (!info.shouldReconnect) {
        clearTimeout(reconnectTimer)
        pushLog(info.message + ' Check the linked device in WhatsApp.')
        if (status === DisconnectReason.loggedOut || status === DisconnectReason.badSession) {
          botActivated = false
          pushLog('Expired session cleared. Reconnecting for a fresh link...')
          rm(sessionPath, { recursive: true, force: true }).then(() => {
            if (!hasWebPanel) scheduleReconnect(1500)
          }).catch(() => {
            pushLog('Could not remove session folder automatically. Please delete: ' + sessionPath)
          })
        }
      } else {
        const waitMs = info.category === 'rate-limited' ? Math.max(retryDelay, info.backoffMs) : retryDelay
        pushLog(info.message + ' Retrying in ' + Math.round(waitMs / 1000) + ' seconds.')
        scheduleReconnect(waitMs)
      }
    }
  })
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (sock !== activeSock) return
    if (type !== 'notify' && type !== 'append') return
    for (const message of messages) {
      const receivedAt = performance.now()
      const jid = message.key.remoteJid
      if (!jid || jid.endsWith('@newsletter') || (jid.endsWith('@broadcast') && jid !== 'status@broadcast')) continue
      if (botSender.isBotMessage(message.key.id)) continue
      const content = unwrapMessage(message.message)
      const text = getText(content).trim()
      if (!botActivated) {
        if (type === 'append' && !isRecentOwnAppend(message, startedAt)) continue
        const pastedId = extractSessionIdFromText(text)
        if (pastedId) {
          try {
            decodeSessionId(pastedId)
            await markBotActivated(sessionPath)
            botActivated = true
            pushLog('Bot activated via Session ID.')
            await botSender.send(sock, jid, styleOutgoing(
              '*Status :* Activated\n*Info :* All commands, Anti-Delete and Anti-ViewOnce are now active.',
              { botName: config.botName, title: 'Bot Active' }
            ), { quoted: message }).catch(reportError)
          } catch {
            await botSender.send(sock, jid, styleOutgoing(
              '*Error :* Invalid Session ID. Copy the Session ID sent after login and paste it again.',
              { botName: config.botName, title: 'Activation' }
            ), { quoted: message }).catch(reportError)
          }
        }
        continue
      }
      antiDelete.handleUpsert(sock, message).catch(reportError)
      if (jid === 'status@broadcast') continue
      if (type === 'append' && !isRecentOwnAppend(message, startedAt)) continue
      if (jid.endsWith('@g.us') && !message.key.fromMe) {
        const hit = await groupGuard.enforce({
          sock,
          message,
          content,
          sendNotice: (targetJid, payload) =>
            botSender.send(sock, targetJid, styleOutgoing(payload, { botName: config.botName, title: 'Group Guard' }))
        }).catch(err => { reportError(err); return null })
        if (hit) continue
      }
      if (!config.prefix || text.length > 4096 || !text.startsWith(config.prefix)) continue
      const [name, ...args] = text.slice(config.prefix.length).trim().split(/\s+/)
      const command = commands.get(name?.toLowerCase())
      if (!command) {
        debug('Unknown command')
        continue
      }
      if (botModeStore.get() === 'private' && !message.key.fromMe) {
        debug('Ignored command (private mode): ' + command.name)
        continue
      }
      const senderKey = message.key.participant || jid
      if (!message.key.fromMe) {
        const gate = rateLimiter.allow(senderKey)
        if (!gate.allowed) {
          debug('Rate limited (' + gate.reason + '): ' + command.name)
          continue
        }
      }
      debug('Command received: ' + command.name + (message.key.fromMe ? ' (own account)' : ''))
      const reply = async (value) => {
        const formatted = styleOutgoing(value, { botName: config.botName, title: command.name })
        const styled = await decorateChannel(formatted, { sock, config, command: command.name })
        const result = await botSender.send(sock, jid, styled, { quoted: message })
        debug('Reply sent: ' + command.name)
        return result
      }
      const react = async (emoji, targetKey = message.key) => {
        try {
          await sock.sendMessage(jid, { react: { text: emoji, key: targetKey } })
        } catch { /* ignore react failures */ }
      }
      await runner.run(jid, message.key.id, async () => {
        try {
          await humanTyping(sock, jid, 300)
          await command.run({ sock, jid, message, content, args, reply, react, config, startedAt, commands, downloadMediaMessage, getCachedMessage: (rJid, id) => antiDelete.getMessage(rJid, id), logger, receivedAt })
        } catch (error) {
          reportError(error)
          await react('❌')
          await reply('The command could not be completed. Please try again.').catch(reportError)
        }
      }).catch(reportError)
    }
  })
  sock.ev.on('messages.update', async (updates) => {
    if (sock !== activeSock) return
    await antiDelete.handleUpdates(sock, updates).catch(reportError)
  })
  sock.ev.on('call', async (calls) => {
    if (sock !== activeSock || !botActivated) return
    for (const call of calls || []) {
      if (call?.status !== 'offer') continue
      if (callBlockStore.isBlocked(call)) {
        try {
          await sock.rejectCall(call.id, call.from)
          pushLog('[CallBlock] Auto-declined call from ' + (call.callerPn || call.from))
        } catch (err) {
          reportError(err)
        }
      }
    }
  })
  sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
    if (sock !== activeSock || action !== 'add') return
    const customWelcome = groupGuardStore.getWelcome(id)
    if (!customWelcome.enabled && !config.welcome) return
    // Wait briefly so WhatsApp finishes syncing the new member's group keys before sending welcome.
    await new Promise(resolve => setTimeout(resolve, 3500))
    if (sock !== activeSock) return
    let groupName = 'Group'
    if (customWelcome.enabled && customWelcome.text.includes('{group}')) {
      try {
        const meta = await groupGuard.getMetadata(sock, id)
        if (meta?.subject) groupName = meta.subject
      } catch { /* fallback */ }
    }
    for (const participant of participants) {
      const pJid = typeof participant === 'string'
        ? participant
        : (participant?.phoneNumber || participant?.id)
      if (!pJid) continue
      const userMention = '@' + pJid.split('@')[0].split(':')[0]
      const welcomeText = customWelcome.enabled
        ? customWelcome.text.replaceAll('{user}', userMention).replaceAll('{group}', groupName)
        : `Welcome to the group, ${userMention}!`
      await botSender.send(sock, id, styleOutgoing(
        { text: welcomeText, mentions: [pJid] },
        { botName: config.botName, title: 'Welcome' }
      )).catch(reportError)
    }
  })
}

function reportError(error) {
  pushLog('Bot error: ' + (error?.message || 'Unknown error'))
}

process.on('unhandledRejection', (reason) => {
  reportError(reason instanceof Error ? reason : new Error(String(reason)))
})

process.on('uncaughtException', (error) => {
  reportError(error)
})

if (hasWebPanel && !sessionSaved) {
  pushLog('Web panel ready. Open your URL to link with Phone Code, QR Code, or deploy a Session ID.')
} else {
  connect().catch(error => {
    reportError(error)
    scheduleReconnect()
  })
}
