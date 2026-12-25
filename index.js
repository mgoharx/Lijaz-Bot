import makeWASocket, { Browsers, DisconnectReason, useMultiFileAuthState, downloadMediaMessage, generateMessageIDV2 } from '@whiskeysockets/baileys'
import pino from 'pino'
import qr from 'qrcode-terminal'
import { readFile, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { createServer } from 'node:http'
import { dirname } from 'node:path'
import { commands, getText } from './src/commands.js'
import { createMessageRunner } from './src/message-runner.js'
import { unwrapMessage, isRecentOwnAppend, createBotSender } from './src/message-routing.js'
import { chooseSessionPath } from './src/session-location.js'
import { styleOutgoing } from './src/chat-style.js'
import { createChannelDecorator } from './src/channel-link.js'
import { classifyDisconnect, createRateLimiter, humanTyping } from './src/safety.js'
import { createAntiDelete } from './src/anti-delete.js'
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
if (!botActivated) console.log('Bot is waiting for Session ID activation. Paste your Session ID in WhatsApp after login.')
const startedAt = Date.now()
const logger = pino({ level: 'silent' })
let reconnectTimer
let connected = false
let retryDelay = 5000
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
  sendToSelf: (sock, jid, content) => botSender.send(sock, jid, content)
})
function debug(message) {
  if (config.debugMessages !== false) console.log('[Messages] ' + message)
}

function scheduleReconnect(delay = retryDelay) {
  clearTimeout(reconnectTimer)
  reconnectTimer = setTimeout(() => connect().catch(error => {
    reportError(error)
    scheduleReconnect()
  }), delay)
  retryDelay = Math.min(retryDelay * 2, 60000)
}

// Render uses PORT to discover the web service.
if (process.env.PORT || process.env.LOCAL_WEB === 'true') {
  const port = Number(process.env.PORT || 3000)
  createServer((req, res) => {
    if (req.method !== 'GET' || !['/', '/healthz'].includes(req.url?.split('?')[0])) {
      res.writeHead(404).end('Not found')
      return
    }
    if (req.url?.split('?')[0] === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ status: connected ? 'connected' : 'waiting' }))
      return
    }
    const name = String(config.botName).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="15"><title>${name}</title>
      <style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1423;color:#f1f6ff;font:16px system-ui,sans-serif}main{width:min(440px,82vw);padding:32px;background:#142338;border:1px solid #30445b;border-radius:24px}.label{color:#70e5ca;font-size:12px;letter-spacing:2px;font-weight:700}h1{font-size:36px;margin:12px 0 24px}.row{padding:16px 0;border-top:1px solid #30445b;display:flex;justify-content:space-between;gap:12px}small{color:#a9bdd1}</style></head>
      <body><main><div class="label">BOT STATUS</div><h1>${name}</h1><div class="row"><span>WhatsApp</span><strong style="color:#70e5ca">${connected ? 'Connected' : 'Waiting'}</strong></div><div class="row"><span>Uptime</span><strong>${Math.floor((Date.now() - startedAt) / 60000)} min</strong></div><div class="row"><span>Commands</span><strong>${new Set(commands.values()).size}</strong></div><small>Updates every 15 seconds</small></main></body></html>`)
  }).listen(port, '0.0.0.0', () => console.log('Health server listening on port ' + port))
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
  let pairingRequested = false
  sock.ev.on('creds.update', saveCreds)
  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr: code }) => {
    if (code) {
      const number = (process.env.PAIRING_NUMBER || '').replace(/\D/g, '')
      if (number && !/^\d{7,15}$/.test(number)) {
        console.log('Invalid pairing number. Use country code and digits. Showing QR instead.')
        qr.generate(code, { small: true })
      } else if (number && !state.creds.registered) {
        if (!pairingRequested) {
          pairingRequested = true
          sock.requestPairingCode(number).then(pairingCode => {
            console.log('WhatsApp > Linked devices > Link with phone number. Pairing code: ' + pairingCode)
          }).catch(error => {
            reportError(error)
            console.log('Pairing code unavailable. Scan the QR instead.')
            qr.generate(code, { small: true })
          })
        }
      } else {
        console.log('WhatsApp > Linked devices > Link a device, then scan the QR code.')
        qr.generate(code, { small: true })
      }
    }
    if (connection === 'open') {
      connected = true
      retryDelay = 5000
      console.log(config.botName + ' connected.')
      setTimeout(async () => {
        try {
          if (!(await shouldSendSessionId(sessionPath))) return
          const myNumber = sock.user?.id?.split('@')[0]?.split(':')[0]
          if (!myNumber) return
          const myJid = myNumber + '@s.whatsapp.net'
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
          console.log('Session ID sent to your WhatsApp Inbox ("You" chat) with Copy button.')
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
        console.log(info.message + ' Check the linked device in WhatsApp.')
        if (status === DisconnectReason.loggedOut || status === DisconnectReason.badSession) {
          botActivated = false
          console.log('Expired session cleared. Reconnecting for a fresh QR / pairing code...')
          rm(sessionPath, { recursive: true, force: true }).then(() => {
            scheduleReconnect(1500)
          }).catch(() => {
            console.log('Could not remove session folder automatically. Please delete: ' + sessionPath)
          })
        }
      } else {
        const waitMs = info.category === 'rate-limited' ? Math.max(retryDelay, info.backoffMs) : retryDelay
        console.log(info.message + ' Retrying in ' + Math.round(waitMs / 1000) + ' seconds.')
        scheduleReconnect(waitMs)
      }
    }
  })
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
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
            console.log('Bot activated via Session ID.')
            await botSender.send(sock, jid, styleOutgoing(
              '*Status :* Activated\n*Info :* All commands and Anti-Delete are now active.',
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
      if (!config.prefix || text.length > 4096 || !text.startsWith(config.prefix)) continue
      const [name, ...args] = text.slice(config.prefix.length).trim().split(/\s+/)
      const command = commands.get(name?.toLowerCase())
      if (!command) {
        debug('Unknown command')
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
    await antiDelete.handleUpdates(sock, updates).catch(reportError)
  })
  if (config.welcome) {
    sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
      if (action !== 'add') return
      for (const participant of participants) {
        const jid = typeof participant === 'string' ? participant : participant.id
        if (!jid) continue
        await botSender.send(sock, id, styleOutgoing(
          { text: 'Welcome to the group, @' + jid.split('@')[0] + '!', mentions: [jid] },
          { botName: config.botName, title: 'Welcome' }
        )).catch(reportError)
      }
    })
  }
}

function reportError(error) {
  console.error('Bot error:', error?.message || 'Unknown error')
}

connect().catch(error => {
  reportError(error)
  scheduleReconnect()
})
