import { performance } from 'node:perf_hooks'
import { downloadContentFromMessage } from '@whiskeysockets/baileys'
import { renderMenu } from './menu-card.js'
import { formatMenu, formatCommandList } from './menu-text.js'
import { formatChatReply } from './chat-style.js'
import { ownerContact } from './contact-card.js'
import { unwrapFullMessage } from './anti-delete.js'
import { uploadedMedia, readUploadedMedia } from './media-files.js'
import { facebookUrl, downloadFacebook } from './facebook-links.js'
import { sleepJitter } from './safety.js'
import { parseChannelUrl } from './channel-link.js'
import {
  tiktokUrl, downloadTikTok,
  instagramUrl, downloadInstagram,
  pinterestUrl, downloadPinterest,
  downloadYouTube
} from './media-downloaders.js'
import { diskwalaUrl, downloadDiskwala } from './rapidapi-media.js'
import {
  MAX_CONVERTER_INPUT_BYTES,
  extractContextInfo,
  getQuotedTarget,
  getMediaTarget,
  hasViewOnceWrapper,
  getOwnJid,
  normalizeTargetJid,
  generateQrPng,
  imageToStickerWebp,
  videoToStickerWebp,
  stickerToMedia,
  convertToVoiceNote,
  convertToMp3,
  formatGroupInfo,
  createModeStore,
  normalizeCallTarget,
  createCallBlockStore,
  muteVideoBuffer,
  imagesToPdfBuffer,
  createAntiEditStore,
  parseScheduleTime,
  createScheduleManager,
  createBotModeStore
} from './general-tools.js'
import {
  createGroupGuardStore,
  RULE_LABELS,
  isGroupAdmin
} from './group-guard.js'

const modeStore = createModeStore()
export const botModeStore = createBotModeStore()
export const callBlockStore = createCallBlockStore()
export const groupGuardStore = createGroupGuardStore()
export const antiEditStore = createAntiEditStore()
export const scheduleManager = createScheduleManager()
const pdfQueues = new Map()

async function canManageGroup(sock, jid, message) {
  if (message?.key?.fromMe) return true
  if (!jid?.endsWith('@g.us')) return false
  try {
    const meta = await sock.groupMetadata(jid)
    return isGroupAdmin(meta, message?.key?.participant, message?.key?.participantAlt)
  } catch {
    return false
  }
}

function makeGroupRuleCommand({ name, aliases, description }) {
  const label = RULE_LABELS[name] || name
  return {
    name,
    aliases,
    category: 'Group',
    description,
    run: async ({ sock, jid, message, args = [], reply, react = noopReact, config }) => {
      if (!jid?.endsWith('@g.us')) {
        await react('❌')
        return reply('*Error :* This command can only be used inside a group.')
      }
      if (!(await canManageGroup(sock, jid, message))) {
        await react('❌')
        return reply('*Error :* Only group admins or the bot owner can change this setting.')
      }
      const sub = (args[0] || '').toLowerCase()
      const current = groupGuardStore.getRule(jid, name)
      const usage =
        `*Usage :*\n` +
        `${config.prefix}${name} on\n` +
        `${config.prefix}${name} off\n` +
        `${config.prefix}${name} delete _(default)_\n` +
        `${config.prefix}${name} kick\n` +
        `${config.prefix}${name} warn <count>`

      if (!sub || sub === 'status') {
        return reply(
          `*Setting :* ${label} Guard\n` +
          `*Status :* ${current.enabled ? 'ON' : 'OFF'}\n` +
          `*Action :* ${current.action}\n` +
          `*Warn Limit :* ${current.warnLimit}\n\n` +
          usage
        )
      }

      let updated
      if (sub === 'on' || sub === 'enable') {
        updated = groupGuardStore.updateRule(jid, name, { enabled: true })
      } else if (sub === 'off' || sub === 'disable') {
        updated = groupGuardStore.updateRule(jid, name, { enabled: false })
      } else if (sub === 'delete' || sub === 'del') {
        updated = groupGuardStore.updateRule(jid, name, { enabled: true, action: 'delete' })
      } else if (sub === 'kick' || sub === 'remove') {
        updated = groupGuardStore.updateRule(jid, name, { enabled: true, action: 'kick' })
      } else if (sub === 'warn' || sub === 'warning') {
        const parsedLimit = args[1] ? Number.parseInt(args[1], 10) : current.warnLimit
        if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 10) {
          await react('❌')
          return reply(`*Error :* Warning limit must be between 1 and 10.\n*Example :* ${config.prefix}${name} warn 3`)
        }
        updated = groupGuardStore.updateRule(jid, name, { enabled: true, action: 'warn', warnLimit: parsedLimit })
      } else {
        await react('❌')
        return reply(`*Error :* Unknown option.\n\n${usage}`)
      }

      const sent = await reply(
        `*Setting :* ${label} Guard\n` +
        `*Status :* ${updated.enabled ? 'ON' : 'OFF'}\n` +
        `*Action :* ${updated.action}` +
        (updated.action === 'warn' ? `\n*Warn Limit :* ${updated.warnLimit} (kick after limit)` : '')
      )
      await reactAfterReply(react, '✅', sent)
    }
  }
}

export function getText(content) {
  return content?.conversation || content?.extendedTextMessage?.text ||
    content?.imageMessage?.caption || content?.videoMessage?.caption || content?.documentMessage?.caption || ''
}

const duration = (ms) => {
  const seconds = Math.floor(ms / 1000)
  return Math.floor(seconds / 3600) + 'h ' + Math.floor(seconds / 60) % 60 + 'm ' + seconds % 60 + 's'
}

const noopReact = async () => {}

let menuImage

async function returnUploadedMedia({ reply, message, content, jid, downloadMediaMessage, logger }, platform, allowed) {
  const media = uploadedMedia(message, content, jid, allowed)
  if (!media) return false
  const buffer = await readUploadedMedia(media, downloadMediaMessage, logger)
  await reply({ document: buffer, mimetype: media.mimetype, fileName: platform + '.' + media.extension })
  return true
}

const reactAfterReply = async (react, emoji, sent, delayMs = 600) => {
  if (!sent?.key) return
  await new Promise(resolve => setTimeout(resolve, delayMs))
  await react(emoji, sent.key)
}

const list = [
  { name: 'menu', aliases: ['help', 'commands'], category: 'Bot System', description: 'Show all commands', run: async ({ reply, react = noopReact, config, commands, message, args = [] }) => {
    const caption = formatMenu(config, commands, { name: message?.pushName, category: args[0] })
    let sent
    if (caption.length > 1024 || (args[0] && caption.startsWith('Available categories:'))) {
      sent = await reply(caption)
    } else {
      try {
        menuImage ||= renderMenu(config, commands).catch(error => { menuImage = undefined; throw error })
        sent = await reply({ image: await menuImage, caption })
      } catch {
        sent = await reply(caption)
      }
    }
    await reactAfterReply(react, '📄', sent)
  } },
  { name: 'ping', aliases: ['p'], category: 'Bot System', description: 'Check bot response', run: async ({ reply, react = noopReact, receivedAt }) => {
    const ms = Math.max(0, performance.now() - (receivedAt ?? performance.now()))
    const sent = await reply('🏓 Pong!\nResponse: ' + ms.toFixed(2) + ' ms')
    await reactAfterReply(react, '⚡', sent)
  } },
  { name: 'uptime', aliases: ['up'], category: 'Bot System', description: 'Show running time', run: async ({ reply, react = noopReact, startedAt }) => {
    const sent = await reply('Uptime: ' + duration(Date.now() - startedAt))
    await reactAfterReply(react, '⏱️', sent)
  } },
  { name: 'allcmds', aliases: ['list', 'commandlist', 'cmds'], category: 'Bot System', description: 'List commands, aliases and descriptions', run: async ({ reply, react = noopReact, config, commands }) => {
    const sent = await reply(formatCommandList(config, commands))
    await reactAfterReply(react, '📋', sent)
  } },
  { name: 'mode', aliases: ['botmode', 'selfmode'], category: 'Bot System', description: 'Switch bot between public and private mode (default private)', run: async ({ message, args = [], reply, react = noopReact, config }) => {
    if (!message?.key?.fromMe) {
      await react('❌')
      return reply('*Error :* Only the bot owner can change bot mode.')
    }
    const sub = (args[0] || '').toLowerCase()
    const current = botModeStore.get()
    const usage = `*Usage :*\n${config.prefix}mode public\n${config.prefix}mode private`
    if (!sub || sub === 'status') {
      return reply(`*Bot Mode :* ${current.toUpperCase()}\n*Info :* ${current === 'private' ? 'Only owner can use commands.' : 'Everyone can use commands.'}\n\n${usage}`)
    }
    if (sub === 'public' || sub === 'private') {
      const next = botModeStore.set(sub)
      const sent = await reply(
        `*Bot Mode :* ${next.toUpperCase()}\n` +
        `*Status :* Updated Successfully\n` +
        `*Info :* ${next === 'private' ? 'Only owner can use commands now.' : 'Everyone can use commands now.'}`
      )
      await reactAfterReply(react, '✅', sent)
      return
    }
    await react('❌')
    return reply(`*Error :* Unknown mode.\n\n${usage}`)
  } },

  // ---------- Media Downloaders (Kosem-Bot style + local yt-dlp fallback) ----------
  { name: 'facebook', aliases: ['fb', 'fbdl', 'facebookdl'], category: 'Media', description: 'Download Facebook HD videos and photos', run: async (ctx) => {
    const { reply, react = noopReact, args = [], config } = ctx
    const raw = args.join(' ').trim()
    if (raw) {
      const url = facebookUrl(raw)
      if (!url) return reply('Please provide a valid Facebook video link.')
      await react('⬇️')
      try {
        const { items, source, title } = await downloadFacebook(url)
        let sentCount = 0
        let failCount = 0
        for (let i = 0; i < items.length; i++) {
          const item = items[i]
          const sendPct = Math.round(80 + ((i + 1) / items.length) * 20)
          const label = items.length > 1 ? ` (${i + 1}/${items.length})` : ''
          const titleLine = i === 0 && title ? '📝 *Title:* ' + title + '\n\n' : ''
          const caption = titleLine + '*BY ' + config.botName.toUpperCase() + '*' + label
          try {
            console.log(`[FB] ${sendPct}% Sending item ${i + 1}/${items.length} (${item.isVideo ? 'VIDEO' : 'PHOTO'}) via WhatsApp...`)
            if (item.isVideo) {
              await reply({ video: item.buffer, mimetype: 'video/mp4', caption })
            } else {
              await reply({ image: item.buffer, mimetype: item.mimetype || 'image/jpeg', caption })
            }
            sentCount++
            console.log(`[FB] ${sendPct}% ✅ Sent item ${i + 1}/${items.length}`)
          } catch (sendErr) {
            failCount++
            console.error(`[FB] ❌ Failed to send item ${i + 1}/${items.length}:`, sendErr?.message || sendErr)
          }
          if (i < items.length - 1) await sleepJitter(1500, 600)
        }
        console.log(`[FB] 100% DONE (${source}): ${sentCount}/${items.length} sent, ${failCount} failed`)
        if (sentCount > 0) {
          await react('✅')
          return
        }
        await react('❌')
        return reply('❌ Failed to send Facebook media to WhatsApp.')
      } catch (err) {
        console.error('[FB] ❌ Command error:', err?.message || err)
        await react('❌')
        return reply('❌ Failed to download Facebook media.\n' + (err?.message || 'The link may be private, expired, or too large.'))
      }
    }
    if (await returnUploadedMedia(ctx, 'facebook', ['image', 'video'])) return
    return reply('Usage: ' + config.prefix + 'facebook <Facebook URL>\nOr reply to a photo/video.')
  } },

  { name: 'instagram', aliases: ['ig', 'insta', 'igdl', 'reels'], category: 'Media', description: 'Download Instagram reels, videos and photos', run: async (ctx) => {
    const { reply, react = noopReact, args = [], config } = ctx
    const raw = args.join(' ').trim()
    if (raw) {
      const url = instagramUrl(raw)
      if (!url) return reply('Please provide a valid Instagram link (post, reel, or video).')
      await react('⬇️')
      try {
        const { items, source, title } = await downloadInstagram(url)
        let sentCount = 0
        let failCount = 0
        for (let i = 0; i < items.length; i++) {
          const item = items[i]
          const sendPct = Math.round(80 + ((i + 1) / items.length) * 20)
          const label = items.length > 1 ? ` (${i + 1}/${items.length})` : ''
          const titleLine = i === 0 && title ? '📝 *Title:* ' + title + '\n\n' : ''
          const caption = titleLine + '*BY ' + config.botName.toUpperCase() + '*' + label
          try {
            console.log(`[IG] ${sendPct}% Sending item ${i + 1}/${items.length} (${item.isVideo ? 'VIDEO' : 'PHOTO'}) via WhatsApp...`)
            if (item.isVideo) {
              await reply({ video: item.buffer, mimetype: 'video/mp4', caption })
            } else {
              await reply({ image: item.buffer, mimetype: item.mimetype || 'image/jpeg', caption })
            }
            sentCount++
            console.log(`[IG] ${sendPct}% ✅ Sent item ${i + 1}/${items.length}`)
          } catch (sendErr) {
            failCount++
            console.error(`[IG] ❌ Failed to send item ${i + 1}/${items.length}:`, sendErr?.message || sendErr)
          }
          if (i < items.length - 1) await sleepJitter(1800, 700)
        }
        console.log(`[IG] 100% DONE (${source}): ${sentCount}/${items.length} sent, ${failCount} failed`)
        if (sentCount > 0) {
          await react('✅')
          return
        }
        await react('❌')
        return reply('❌ Failed to send Instagram media to WhatsApp.')
      } catch (err) {
        console.error('[IG] ❌ Command error:', err?.message || err)
        await react('❌')
        return reply('❌ Failed to download Instagram media.\n' + (err?.message || 'The post may be private or unavailable.'))
      }
    }
    if (await returnUploadedMedia(ctx, 'instagram', ['image', 'video'])) return
    return reply('Usage: ' + config.prefix + 'instagram <Instagram URL>\nOr reply to a photo/video.')
  } },

  { name: 'tiktok', aliases: ['tt', 'ttdl', 'tiktokdl'], category: 'Media', description: 'Download HD TikTok videos and photo slideshows without watermark', run: async (ctx) => {
    const { reply, react = noopReact, args = [], config } = ctx
    const raw = args.join(' ').trim()
    if (raw) {
      const url = tiktokUrl(raw)
      if (!url) return reply('Please provide a valid TikTok link.')
      await react('⬇️')
      try {
        const data = await downloadTikTok(url)
        const items = Array.isArray(data.items) && data.items.length
          ? data.items
          : [{ url: data.url, buffer: data.buffer, isVideo: true, mimetype: data.mimetype || 'video/mp4' }]
        let sentCount = 0
        let failCount = 0
        for (let i = 0; i < items.length; i++) {
          const item = items[i]
          const sendPct = Math.round(80 + ((i + 1) / items.length) * 20)
          const label = items.length > 1 ? ` (${i + 1}/${items.length})` : ''
          const titleLine = i === 0 && data.title ? '📝 *Title:* ' + data.title + '\n\n' : ''
          const caption = titleLine + '*BY ' + config.botName.toUpperCase() + '*' + label
          try {
            console.log(`[TT] ${sendPct}% Sending item ${i + 1}/${items.length} (${item.isVideo ? 'VIDEO' : 'PHOTO'}) via WhatsApp...`)
            if (item.isVideo) {
              await reply({ video: item.buffer || { url: item.url }, mimetype: item.mimetype || 'video/mp4', caption })
            } else {
              await reply({ image: item.buffer || { url: item.url }, mimetype: item.mimetype || 'image/jpeg', caption })
            }
            sentCount++
            console.log(`[TT] ${sendPct}% ✅ Sent item ${i + 1}/${items.length}`)
          } catch (sendErr) {
            failCount++
            console.error(`[TT] ❌ Failed to send item ${i + 1}/${items.length}:`, sendErr?.message || sendErr)
          }
          if (i < items.length - 1) await sleepJitter(1500, 600)
        }
        console.log(`[TT] 100% DONE (${data.source || 'tiktok'}): ${sentCount}/${items.length} sent, ${failCount} failed`)
        if (sentCount > 0) {
          await react('✅')
          return
        }
        await react('❌')
        return reply('❌ Failed to send TikTok media to WhatsApp.')
      } catch (err) {
        console.error('[TT] ❌ Command error:', err?.message || err)
        await react('❌')
        return reply('❌ Failed to download TikTok media.\n' + (err?.message || 'The link may be private, deleted, or unavailable.'))
      }
    }
    if (await returnUploadedMedia(ctx, 'tiktok', ['image', 'video'])) return
    return reply('Usage: ' + config.prefix + 'tiktok <TikTok URL>\nOr reply to a photo/video.')
  } },

  { name: 'pinterest', aliases: ['pin', 'pindl', 'pinterestdl'], category: 'Media', description: 'Download images or videos from Pinterest', run: async (ctx) => {
    const { reply, react = noopReact, args = [], config } = ctx
    const raw = args.join(' ').trim()
    if (raw) {
      const url = pinterestUrl(raw)
      if (!url) return reply('Please provide a valid Pinterest pin URL (pinterest.com/pin/... or pin.it/...).')
      await react('⬇️')
      try {
        const pin = await downloadPinterest(url)
        const lines = ['📌 *' + pin.title + '*']
        if (pin.author) lines.push('👤 Author: ' + pin.author)
        lines.push('', '*BY ' + config.botName.toUpperCase() + '*')
        const caption = lines.join('\n')
        await react('✅')
        if (pin.isVideo) {
          return reply({ video: pin.buffer || { url: pin.url }, mimetype: 'video/mp4', caption })
        }
        return reply({ image: pin.buffer || { url: pin.url }, caption })
      } catch (err) {
        await react('❌')
        return reply('❌ Failed to download Pinterest media.\n' + (err?.message || 'The pin may be private or unavailable.'))
      }
    }
    if (await returnUploadedMedia(ctx, 'pinterest', ['image', 'video'])) return
    return reply('Usage: ' + config.prefix + 'pinterest <Pinterest URL>\nOr reply to a photo/video.')
  } },

  { name: 'youtube', aliases: ['yt', 'ytdl', 'ytmp4'], category: 'Media', description: 'Download YouTube videos (link or search query)', run: async (ctx) => {
    const { reply, react = noopReact, args = [], config } = ctx
    const raw = args.join(' ').trim()
    if (raw) {
      await react('⬇️')
      try {
        const data = await downloadYouTube(raw)
        const caption = (data.title ? '🎬 *' + data.title + '*\n\n' : '') + '*BY ' + config.botName.toUpperCase() + '*'
        console.log(`[YT] 95% Sending video via WhatsApp (${(data.buffer.length / 1024 / 1024).toFixed(2)} MB)...`)
        await reply({ video: data.buffer, mimetype: 'video/mp4', caption })
        console.log(`[YT] 100% DONE (${data.source}): 1/1 sent`)
        await react('✅')
        return
      } catch (err) {
        console.error('[YT] ❌ Command error:', err?.message || err)
        await react('❌')
        return reply('❌ Failed to download YouTube video.\n' + (err?.message || 'The video may be restricted or unavailable.'))
      }
    }
    if (await returnUploadedMedia(ctx, 'youtube', ['video'])) return
    return reply('Usage: ' + config.prefix + 'youtube <YouTube URL or search query>\nOr reply to a video.')
  } },

  { name: 'diskwala', aliases: ['dw'], category: 'Media', description: 'Download Diskwala MP4 videos and PNG/JPG photos', run: async (ctx) => {
    const { reply, react = noopReact, args = [], config } = ctx
    const raw = args.join(' ').trim()
    const target = diskwalaUrl(raw)
    if (target) {
      await react('⬇️')
      try {
        const data = await downloadDiskwala(target)
        const caption = (data.fileName ? '📝 *Title:* ' + data.fileName + '\n\n' : '') + '*BY ' + config.botName.toUpperCase() + '*'
        if (data.isVideo) {
          await reply({ video: data.buffer, mimetype: data.mimetype, caption })
        } else if (data.isImage) {
          await reply({ image: data.buffer, mimetype: data.mimetype, caption })
        } else {
          await reply({ document: data.buffer, mimetype: data.mimetype, fileName: data.fileName, caption })
        }
        await react('✅')
        return
      } catch (err) {
        console.error('[DW] ❌ Command error:', err?.message || err)
        await react('❌')
        return reply('❌ Failed to download Diskwala media.\n' + (err?.message || 'The link may be invalid or unavailable.'))
      }
    }
    return reply('Usage: ' + config.prefix + 'diskwala <Diskwala URL>\nShortcut: ' + config.prefix + 'dw <Diskwala URL>')
  } },

  { name: 'about', aliases: ['abt'], category: 'About', description: 'Owner and developer information', run: async ({ reply, react = noopReact, config }) => {
    const contact = ownerContact(config)
    if (contact) {
      const contactMessage = await reply(contact)
      if (contactMessage?.key) await react('👑', contactMessage.key)
    }
    const infoText = [
      '❖ ── ✦ *OWNER INFO* ✦ ── ❖',
      '',
      '👑 *Name:* ' + (config.ownerName || 'Owner'),
      '🛡️ *Role:* ' + (config.ownerRole || 'Developer'),
      '📱 *Action:* Tap the contact card above to send a direct message.',
      '',
      '╰━━━━━━━━━━━━┈⊷'
    ].join('\n')
    const infoMessage = await reply(infoText)
    if (infoMessage?.key) await react('ℹ️', infoMessage.key)
  } },

  // ---------- General Commands ----------
  { name: 'getdp', aliases: ['dp', 'pp', 'getpp', 'getpic', 'avatar', 'profilepic', 'gp'], category: 'General', description: 'Get profile picture of a user or group (default inbox)', run: async ({ sock, jid, message, args = [], reply, react = noopReact, config }) => {
    const option = args[0]?.toLowerCase()
    if (option === 'inbox' || option === 'chat') {
      const mode = modeStore.set('getdp', option)
      const info = mode === 'inbox'
        ? '*Mode :* Inbox\n*Status :* Updated Successfully\n*Info :* Profile pictures will go to your inbox and the command message will be deleted.'
        : '*Mode :* Chat\n*Status :* Updated Successfully\n*Info :* Profile pictures will be sent in the current chat.'
      const sent = await reply(info)
      await reactAfterReply(react, '✅', sent)
      return
    }
    const isInbox = modeStore.get('getdp') === 'inbox'
    if (isInbox && message?.key) {
      await sock.sendMessage(jid, { delete: message.key }).catch(() => {})
    }
    const sendJid = isInbox ? (getOwnJid(sock) || jid) : jid
    const deliver = (payload) => {
      if (!isInbox) return reply(payload)
      const styled = typeof payload === 'string'
        ? { text: formatChatReply(payload, { botName: config.botName, title: 'getdp' }) }
        : { ...payload, ...(typeof payload.caption === 'string' ? { caption: formatChatReply(payload.caption, { botName: config.botName, title: 'getdp' }) } : {}) }
      return sock.sendMessage(sendJid, styled)
    }
    const ctx = extractContextInfo(message)
    let target = ''
    if (ctx?.quotedMessage && ctx.participant) {
      target = ctx.participant
    } else if (ctx?.mentionedJid?.length) {
      target = ctx.mentionedJid[0]
    } else if (args.length) {
      target = normalizeTargetJid(args.join(''))
    } else {
      target = jid
    }
    if (!target) {
      return deliver('*Error :* Could not identify the target.\n*Usage :* ' + config.prefix + 'getdp (reply/tag/number)')
    }
    try {
      const url = await sock.profilePictureUrl(target, 'image')
      if (!url) return deliver('*Status :* Profile picture not found or hidden.')
      const res = await fetch(url)
      if (!res.ok) throw new Error('Failed to fetch profile picture.')
      const buffer = Buffer.from(await res.arrayBuffer())
      const isGroup = target.endsWith('@g.us')
      const key = message?.key || {}
      const altJid = key.participantAlt || (!isGroup ? key.remoteJidAlt : '') || ''
      const mentionJid = (!isGroup && target.endsWith('@lid') && altJid && altJid.endsWith('@s.whatsapp.net'))
        ? altJid
        : target
      const user = mentionJid.split('@')[0].split(':')[0]
      const caption = isGroup
        ? '*Target :* Group Icon'
        : `*User :* @${user}`
      const sent = await deliver({ image: buffer, caption, mentions: !isGroup ? [mentionJid] : undefined })
      if (!isInbox) await reactAfterReply(react, '🖼️', sent)
    } catch {
      await deliver('*Status :* Profile picture not found.\n*Reason :* It may be hidden, deleted, or not set.')
    }
  } },

  { name: 'groupinfo', aliases: ['ginfo', 'gdetails', 'groupdetails', 'groupstats', 'chatinfo'], category: 'Group', description: 'Show group information', run: async ({ sock, jid, reply, react = noopReact }) => {
    if (!jid?.endsWith('@g.us')) return reply('*Error :* This command only works in groups.')
    try {
      const metadata = await sock.groupMetadata(jid)
      const { text, mentions } = formatGroupInfo(metadata)
      const sent = await reply({ text, mentions })
      await reactAfterReply(react, '👥', sent)
    } catch (err) {
      await reply('*Error :* ' + (err?.message || 'Could not fetch group info.'))
    }
  } },

  { name: 'qr', aliases: ['qrcode', 'makeqr', 'qrgen', 'texttoqr'], category: 'General', description: 'Generate a QR code from text or link', run: async ({ message, jid, args = [], reply, react = noopReact, config }) => {
    const quoted = getQuotedTarget(message, jid)
    const text = args.join(' ').trim() || quoted?.content?.conversation || quoted?.content?.extendedTextMessage?.text || ''
    if (!text) {
      return reply('*Error :* Please provide text or a link.\n*Usage :* ' + config.prefix + 'qr https://example.com')
    }
    try {
      const buffer = await generateQrPng(text)
      const preview = text.length > 180 ? text.slice(0, 177) + '...' : text
      const sent = await reply({ image: buffer, caption: '*Status :* Generated Successfully\n*Content :* ' + preview })
      await reactAfterReply(react, '✅', sent)
    } catch (err) {
      await reply('*Error :* ' + (err?.message || 'Could not generate QR code.'))
    }
  } },

  { name: 'sendvc', aliases: ['svc', 'sendvoice', 'sendvn', 'svn', 'vc'], category: 'General', description: 'Send audio or video as a WhatsApp voice note', run: async ({ sock, jid, message, args = [], reply, react = noopReact, downloadMediaMessage, logger, config }) => {
    const isOneTime = args[0]?.toLowerCase() === 'onetime'
    const numArg = isOneTime ? args[1] : args[0]
    const targetJid = numArg ? normalizeTargetJid(numArg) : jid
    if (numArg && !targetJid) {
      return reply('*Error :* Invalid phone number.\n*Usage :* ' + config.prefix + 'sendvc [onetime] <number>')
    }
    const mediaTarget = getMediaTarget(message, jid)
    const content = mediaTarget.content
    const isAudio = Boolean(content.audioMessage)
    const isVideo = Boolean(content.videoMessage || content.ptvMessage)
    const isAudioDoc = Boolean(content.documentMessage?.mimetype?.startsWith('audio/'))
    const isVideoDoc = Boolean(content.documentMessage?.mimetype?.startsWith('video/'))
    if (!isAudio && !isVideo && !isAudioDoc && !isVideoDoc) {
      return reply('*Error :* Reply to an audio, voice note, or video.\n*Usage :* ' + config.prefix + 'sendvc [onetime] [number]')
    }
    await react('⏳')
    try {
      const buffer = await downloadMediaMessage(mediaTarget, 'buffer', {}, { logger, reuploadRequest: sock?.updateMediaMessage })
      if (!buffer?.length) throw new Error('Could not download media.')
      if (buffer.length > MAX_CONVERTER_INPUT_BYTES) throw new Error('File exceeds 50 MB limit.')
      const ext = isVideo || isVideoDoc ? '.mp4' : '.bin'
      const ogg = await convertToVoiceNote(buffer, ext)
      const sent = await sock.sendMessage(targetJid, {
        audio: ogg,
        mimetype: 'audio/ogg; codecs=opus',
        ptt: true,
        viewOnce: isOneTime
      })
      if (targetJid !== jid) {
        const user = targetJid.split('@')[0]
        await reply(`*Status :* Delivered Successfully\n*Type :* ${isOneTime ? 'View-Once Voice Note' : 'Voice Note'}\n*To :* +${user}`)
      }
      await react('✅')
    } catch (err) {
      await react('❌')
      await reply('*Error :* ' + (err?.message || 'Failed to convert voice note.'))
    }
  } },

  { name: 'simage', aliases: ['toimg', 'stickertoimg', 'sticker2img', 's2i', 'toimage'], category: 'General', description: 'Convert a sticker to image (PNG) or video (MP4)', run: async ({ sock, jid, message, reply, react = noopReact, downloadMediaMessage, logger, config }) => {
    const target = getQuotedTarget(message, jid)
    const sticker = target?.content?.stickerMessage
    if (!target || !sticker) {
      return reply('*Error :* Please reply to a sticker.\n*Usage :* ' + config.prefix + 'simage')
    }
    await react('⏳')
    try {
      const buffer = await downloadMediaMessage(target, 'buffer', {}, { logger, reuploadRequest: sock?.updateMediaMessage })
      if (!buffer?.length) throw new Error('Could not download sticker.')
      const isAnimated = Boolean(sticker.isAnimated || sticker.mimetype?.includes('animated'))
      const out = await stickerToMedia(buffer, isAnimated)
      const sent = out.kind === 'video'
        ? await reply({ video: out.buffer, mimetype: out.mimetype, gifPlayback: true })
        : await reply({ image: out.buffer, mimetype: out.mimetype })
      await reactAfterReply(react, '✅', sent)
    } catch (err) {
      await react('❌')
      await reply('*Error :* ' + (err?.message || 'Could not convert sticker.'))
    }
  } },

  { name: 'status', aliases: ['save', 'savestatus', 'downloadstatus', 'st'], category: 'General', description: 'Save a replied WhatsApp status (photo, video, audio or text)', run: async ({ sock, jid, message, reply, react = noopReact, downloadMediaMessage, logger, config }) => {
    const target = getQuotedTarget(message, jid)
    if (!target || !target.isStatus) {
      return reply('*Error :* Open a WhatsApp status, tap Reply, and send ' + config.prefix + 'status')
    }
    const c = target.content
    await react('⏳')
    try {
      if (c.conversation || c.extendedTextMessage?.text) {
        const text = c.conversation || c.extendedTextMessage?.text
        const sent = await reply('*Text :* ' + text)
        await reactAfterReply(react, '✅', sent)
        return
      }
      if (c.imageMessage || c.videoMessage || c.audioMessage) {
        const buffer = await downloadMediaMessage(target, 'buffer', {}, { logger, reuploadRequest: sock?.updateMediaMessage })
        if (!buffer?.length) throw new Error('Status media expired or unavailable.')
        let sent
        if (c.imageMessage) {
          const cap = c.imageMessage.caption ? '*Caption :* ' + c.imageMessage.caption : '*Type :* Status Photo'
          sent = await reply({ image: buffer, caption: cap })
        } else if (c.videoMessage) {
          const cap = c.videoMessage.caption ? '*Caption :* ' + c.videoMessage.caption : '*Type :* Status Video'
          sent = await reply({ video: buffer, mimetype: 'video/mp4', caption: cap })
        } else {
          sent = await reply({ audio: buffer, mimetype: c.audioMessage.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(c.audioMessage.ptt) })
        }
        await reactAfterReply(react, '✅', sent)
        return
      }
      await react('⚠️')
      await reply('*Error :* Unsupported status format.')
    } catch (err) {
      await react('❌')
      await reply('*Error :* ' + (err?.message || 'Status could not be saved. It may be expired.'))
    }
  } },

  { name: 'sticker', aliases: ['s', 'stiker', 'stc', 'makesticker'], category: 'General', description: 'Convert an image, GIF or short video to a sticker', run: async ({ sock, jid, message, reply, react = noopReact, downloadMediaMessage, logger, config }) => {
    const target = getMediaTarget(message, jid)
    const c = target.content
    const isImg = Boolean(c.imageMessage || c.documentMessage?.mimetype?.startsWith('image/'))
    const isVid = Boolean(c.videoMessage || c.ptvMessage || c.documentMessage?.mimetype?.startsWith('video/') || c.documentMessage?.mimetype?.includes('gif'))
    if (!isImg && !isVid) {
      return reply('*Error :* Please send or reply to an image, GIF, or short video.\n*Usage :* ' + config.prefix + 'sticker')
    }
    await react('⏳')
    try {
      const buffer = await downloadMediaMessage(target, 'buffer', {}, { logger, reuploadRequest: sock?.updateMediaMessage })
      if (!buffer?.length) throw new Error('Could not download media.')
      if (buffer.length > MAX_CONVERTER_INPUT_BYTES) throw new Error('File exceeds 50 MB limit.')
      const webp = isVid
        ? await videoToStickerWebp(buffer, config.botName)
        : await imageToStickerWebp(buffer, config.botName)
      const sent = await reply({ sticker: webp })
      await reactAfterReply(react, '✅', sent)
    } catch (err) {
      await react('❌')
      await reply('*Error :* ' + (err?.message || 'Could not create sticker.'))
    }
  } },

  { name: 'viewonce', aliases: ['vv', 'revealvo'], category: 'General', description: 'Reveal a replied view-once photo, video or audio', run: async ({ sock, jid, message, reply, react = noopReact, downloadMediaMessage, getCachedMessage, logger, config }) => {
    const target = getQuotedTarget(message, jid)
    if (!target) {
      return reply('*Error :* Please reply to a view-once message.\n*Usage :* ' + config.prefix + 'viewonce')
    }
    if (!hasViewOnceWrapper(target.rawContent)) {
      return reply('*Error :* This is not a view-once message.')
    }
    const hasUsableMedia = (obj) => Boolean(obj && (obj.url || obj.directPath) && obj.mediaKey && obj.mediaKey.length > 0)
    const pickMedia = (content) => {
      if (content?.imageMessage) return { key: 'imageMessage', type: 'image', obj: content.imageMessage }
      if (content?.videoMessage) return { key: 'videoMessage', type: 'video', obj: content.videoMessage }
      if (content?.audioMessage) return { key: 'audioMessage', type: 'audio', obj: content.audioMessage }
      return null
    }
    let picked = pickMedia(target.content)
    let downloadKey = target.key
    if (!hasUsableMedia(picked?.obj) && getCachedMessage && target.key?.id) {
      const cached = getCachedMessage(target.key.remoteJid, target.key.id)
      const cachedContent = cached?.message ? unwrapFullMessage(cached.message) : null
      const cachedPicked = pickMedia(cachedContent)
      if (cachedPicked && hasUsableMedia(cachedPicked.obj)) {
        picked = cachedPicked
        downloadKey = cached.key || downloadKey
      }
    }
    if (!picked) {
      return reply('*Error :* Unsupported view-once media type.')
    }
    if (!hasUsableMedia(picked.obj)) {
      return reply('*Error :* Unable to load this view-once media.')
    }
    const { key: mediaKey, type: mediaType, obj: mediaObj } = picked
    await react('⏳')
    try {
      let buffer
      try {
        const stream = await downloadContentFromMessage(mediaObj, mediaType)
        const chunks = []
        for await (const chunk of stream) chunks.push(chunk)
        buffer = Buffer.concat(chunks)
      } catch {
        buffer = await downloadMediaMessage(
          { key: downloadKey, message: { [mediaKey]: mediaObj } },
          'buffer',
          {},
          { logger, reuploadRequest: sock?.updateMediaMessage }
        )
      }
      if (!buffer?.length) throw new Error('Could not download view-once media.')
      let sent
      if (mediaKey === 'imageMessage') {
        const cap = mediaObj.caption ? '*Type :* View-Once Photo\n*Caption :* ' + mediaObj.caption : '*Type :* View-Once Photo'
        sent = await reply({ image: buffer, caption: cap, mimetype: mediaObj.mimetype || 'image/jpeg' })
      } else if (mediaKey === 'videoMessage') {
        const cap = mediaObj.caption ? '*Type :* View-Once Video\n*Caption :* ' + mediaObj.caption : '*Type :* View-Once Video'
        sent = await reply({ video: buffer, mimetype: mediaObj.mimetype || 'video/mp4', caption: cap })
      } else {
        sent = await reply({ audio: buffer, mimetype: mediaObj.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(mediaObj.ptt) })
      }
      await reactAfterReply(react, '✅', sent)
    } catch (err) {
      await react('❌')
      await reply('*Error :* ' + (err?.message || 'Could not reveal view-once media.')).catch(() => {})
    }
  } },

  { name: 'call', aliases: ['callblock', 'blockcall', 'unblockcall'], category: 'General', description: 'Auto-decline incoming calls from a number or chat', run: async ({ jid, message, args = [], reply, react = noopReact, config }) => {
    if (!message?.key?.fromMe) {
      await react('❌')
      return reply('*Error :* Only the bot owner can manage call blocking.')
    }
    const action = (args[0] || '').toLowerCase()
    if (action === 'list') {
      const blocked = callBlockStore.list()
      if (!blocked.length) {
        const sent = await reply('*Blocked Calls :* None\n*Usage :* ' + config.prefix + 'call block <number>')
        await reactAfterReply(react, '✅', sent)
        return
      }
      const mentions = blocked.map(entry => entry.endsWith('@lid') ? entry : `${entry}@s.whatsapp.net`)
      const lines = blocked.map((entry, idx) => `${idx + 1}. @${entry.split('@')[0]}`)
      const sent = await reply({
        text: `*Blocked Calls (${blocked.length}) :*\n` + lines.join('\n'),
        mentions
      })
      await reactAfterReply(react, '✅', sent)
      return
    }
    if (action !== 'block' && action !== 'unblock') {
      return reply(
        '*Usage :*\n' +
        config.prefix + 'call block <number>\n' +
        config.prefix + 'call unblock <number>\n' +
        config.prefix + 'call list\n' +
        '_Or run in a private chat / reply to someone._'
      )
    }

    const rawArg = args.slice(1).join(' ').trim()
    const ctx = extractContextInfo(message)
    const quoted = getQuotedTarget(message, jid)
    const targets = []
    if (rawArg) {
      targets.push(rawArg)
    } else if (ctx?.mentionedJid?.length) {
      targets.push(ctx.mentionedJid[0])
    } else if (quoted?.key?.participant || (quoted?.key?.remoteJid && !quoted.key.remoteJid.endsWith('@g.us'))) {
      targets.push(quoted.key.participant || quoted.key.remoteJid)
    } else if (jid && !jid.endsWith('@g.us') && jid !== 'status@broadcast') {
      if (message?.key?.remoteJidAlt) targets.push(message.key.remoteJidAlt)
      targets.push(jid)
    }

    const normalized = [...new Set(targets.map(normalizeCallTarget).filter(Boolean))]
    if (!normalized.length) {
      await react('❌')
      return reply('*Error :* Please enter a valid number or use this inside a private chat.\n*Usage :* ' + config.prefix + 'call ' + action + ' <number>')
    }

    const displayKey = normalized.find(k => !k.endsWith('@lid')) || normalized[0]
    const displayUser = displayKey.split('@')[0]
    const mentionJid = displayKey.endsWith('@lid') ? displayKey : `${displayKey}@s.whatsapp.net`

    if (action === 'block') {
      callBlockStore.block(...normalized)
      const sent = await reply({
        text: `*Action :* Call Blocked\n*User :* @${displayUser}\n*Status :* Incoming calls will be auto-declined.`,
        mentions: [mentionJid]
      })
      await reactAfterReply(react, '✅', sent)
    } else {
      callBlockStore.unblock(...normalized)
      const sent = await reply({
        text: `*Action :* Call Unblocked\n*User :* @${displayUser}\n*Status :* Incoming calls are now allowed.`,
        mentions: [mentionJid]
      })
      await reactAfterReply(react, '✅', sent)
    }
  } },

  { name: 'antieditmsg', aliases: ['antiedit', 'aem'], category: 'General', description: 'Toggle edited message alerts to your inbox (default off)', run: async ({ message, args = [], reply, react = noopReact, config }) => {
    if (!message?.key?.fromMe) {
      await react('❌')
      return reply('*Error :* Only the bot owner can change Anti-Edit settings.')
    }
    const sub = (args[0] || '').toLowerCase()
    const current = antiEditStore.isEnabled()
    const usage = `*Usage :*\n${config.prefix}antieditmsg on\n${config.prefix}antieditmsg off`
    if (!sub || sub === 'status') {
      return reply(`*Setting :* Anti-Edit Message\n*Status :* ${current ? 'ON' : 'OFF'}\n\n${usage}`)
    }
    if (sub === 'on' || sub === 'enable') {
      antiEditStore.setEnabled(true)
      const sent = await reply('*Setting :* Anti-Edit Message\n*Status :* ON\n*Info :* Edited messages (old + new) will be sent to your inbox.')
      await reactAfterReply(react, '✅', sent)
      return
    }
    if (sub === 'off' || sub === 'disable') {
      antiEditStore.setEnabled(false)
      const sent = await reply('*Setting :* Anti-Edit Message\n*Status :* OFF')
      await reactAfterReply(react, '✅', sent)
      return
    }
    await react('❌')
    return reply(`*Error :* Unknown option.\n\n${usage}`)
  } },

  { name: 'schedulemsg', aliases: ['schedule', 'smsg', 'later'], category: 'General', description: 'Schedule a message to be sent later (time or HH:MM)', run: async ({ jid, message, args = [], reply, react = noopReact, config }) => {
    if (!message?.key?.fromMe) {
      await react('❌')
      return reply('*Error :* Only the bot owner can schedule messages.')
    }
    const first = (args[0] || '').toLowerCase()
    const usage =
      '*Usage :*\n' +
      `${config.prefix}schedulemsg <time> <message>\n` +
      `${config.prefix}schedulemsg <number> <time> <message>\n` +
      `${config.prefix}schedulemsg list\n` +
      `${config.prefix}schedulemsg cancel <id>\n` +
      '_Time examples: 30s, 10m, 2h, 1d, 23:30_'

    if (first === 'list') {
      const items = scheduleManager.list()
      if (!items.length) {
        const sent = await reply('*Scheduled Messages :* None\n\n' + usage)
        await reactAfterReply(react, '✅', sent)
        return
      }
      const tz = config.timezone || 'Asia/Karachi'
      const lines = items.map(item => {
        const when = new Date(item.runAt).toLocaleString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric', hour12: true })
        const preview = item.text.length > 40 ? item.text.slice(0, 40) + '...' : item.text
        return `*#${item.id}* | ${when}\n↳ To: ${item.targetJid.split('@')[0]}\n↳ ${preview}`
      })
      const sent = await reply(`*Scheduled Messages (${items.length}) :*\n\n` + lines.join('\n\n'))
      await reactAfterReply(react, '✅', sent)
      return
    }
    if (first === 'cancel' || first === 'del' || first === 'delete') {
      const id = args[1]
      if (!id) return reply(`*Usage :* ${config.prefix}schedulemsg cancel <id>`)
      const ok = scheduleManager.cancel(id)
      const sent = await reply(ok ? `*Action :* Cancelled scheduled message #${id}` : `*Error :* Scheduled message #${id} not found.`)
      await reactAfterReply(react, ok ? '✅' : '❌', sent)
      return
    }

    if (args.length < 2) {
      return reply(usage)
    }

    const tz = config.timezone || 'Asia/Karachi'
    let targetJid = jid
    let parsedTime = parseScheduleTime(args[0], Date.now(), tz)
    let textStartIdx = 1

    if (!parsedTime) {
      const maybeTarget = normalizeTargetJid(args[0])
      const secondTime = maybeTarget ? parseScheduleTime(args[1], Date.now(), tz) : null
      if (!maybeTarget || !secondTime || args.length < 3) {
        await react('❌')
        return reply(`*Error :* Invalid time or format.\n\n${usage}`)
      }
      targetJid = maybeTarget
      parsedTime = secondTime
      textStartIdx = 2
    }

    const msgText = args.slice(textStartIdx).join(' ').trim()
    if (!msgText) {
      await react('❌')
      return reply(`*Error :* Please enter a message.\n\n${usage}`)
    }

    const entry = scheduleManager.schedule({ targetJid, text: msgText, runAt: parsedTime.runAt })
    const when = new Date(entry.runAt).toLocaleString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', second: '2-digit', month: 'short', day: 'numeric', hour12: true })
    const sent = await reply(
      `*Action :* Message Scheduled\n` +
      `*ID :* #${entry.id}\n` +
      `*To :* ${targetJid === jid ? 'This Chat' : '@' + targetJid.split('@')[0]}\n` +
      `*Time :* ${when}\n` +
      `*Message :* ${msgText}`
    )
    await reactAfterReply(react, '✅', sent)
  } },

  // ---------- Group Commands ----------
  makeGroupRuleCommand({
    name: 'antistatusmention',
    aliases: ['antistatus', 'asm'],
    description: 'Block group status mentions (delete/kick/warn)'
  }),
  makeGroupRuleCommand({
    name: 'antilink',
    aliases: ['al'],
    description: 'Block links in group (delete/kick/warn)'
  }),
  makeGroupRuleCommand({
    name: 'antisticker',
    aliases: ['as'],
    description: 'Block stickers in group (delete/kick/warn)'
  }),
  makeGroupRuleCommand({
    name: 'antivideo',
    aliases: ['av'],
    description: 'Block videos in group (delete/kick/warn)'
  }),
  makeGroupRuleCommand({
    name: 'antichannel',
    aliases: ['antichannelspost', 'antichannelpost', 'acp'],
    description: 'Block channel posts (delete/kick/warn)'
  }),

  { name: 'resetwarn', aliases: ['clearwarn', 'rw'], category: 'Group', description: 'Reset warnings for a group member or all members', run: async ({ sock, jid, message, args = [], reply, react = noopReact, config }) => {
    if (!jid?.endsWith('@g.us')) {
      await react('❌')
      return reply('*Error :* This command can only be used inside a group.')
    }
    if (!(await canManageGroup(sock, jid, message))) {
      await react('❌')
      return reply('*Error :* Only group admins or the bot owner can reset warnings.')
    }
    const rawArg = args.join(' ').trim().toLowerCase()
    if (rawArg === 'all') {
      const count = groupGuardStore.resetAllWarnings(jid)
      const sent = await reply(`*Action :* Warnings Reset\n*Cleared :* ${count} member(s)`)
      await reactAfterReply(react, '✅', sent)
      return
    }
    const ctx = extractContextInfo(message)
    const quoted = getQuotedTarget(message, jid)
    const target =
      (ctx?.mentionedJid?.[0]) ||
      (quoted?.key?.participant) ||
      (rawArg ? normalizeTargetJid(rawArg) : '')
    if (!target) {
      return reply(
        '*Usage :*\n' +
        `${config.prefix}resetwarn @user\n` +
        `${config.prefix}resetwarn <number>\n` +
        `${config.prefix}resetwarn all\n` +
        '_Or reply to a member message._'
      )
    }
    const user = target.split('@')[0].split(':')[0]
    const had = groupGuardStore.resetWarning(jid, target)
    const sent = await reply({
      text: had
        ? `*Action :* Warnings Reset\n*User :* @${user}\n*Warnings :* 0`
        : `*User :* @${user}\n*Warnings :* Already 0`,
      mentions: [target]
    })
    await reactAfterReply(react, '✅', sent)
  } },

  { name: 'setwelcome', aliases: ['welcome'], category: 'Group', description: 'Set or toggle custom welcome message for this group', run: async ({ sock, jid, message, args = [], reply, react = noopReact, config }) => {
    if (!jid?.endsWith('@g.us')) {
      await react('❌')
      return reply('*Error :* This command can only be used inside a group.')
    }
    if (!(await canManageGroup(sock, jid, message))) {
      await react('❌')
      return reply('*Error :* Only group admins or the bot owner can change welcome message.')
    }
    const rawText = args.join(' ').trim()
    const lower = rawText.toLowerCase()
    const current = groupGuardStore.getWelcome(jid)
    const usage =
      '*Usage :*\n' +
      `${config.prefix}setwelcome <message>\n` +
      `${config.prefix}setwelcome on\n` +
      `${config.prefix}setwelcome off\n` +
      '_Placeholders: {user} and {group}_'

    if (!rawText || lower === 'status') {
      return reply(
        `*Setting :* Group Welcome\n*Status :* ${current.enabled ? 'ON' : 'OFF'}\n*Message :* ${current.text}\n\n${usage}`
      )
    }
    if (lower === 'on' || lower === 'enable') {
      const next = groupGuardStore.setWelcome(jid, { enabled: true })
      const sent = await reply(`*Setting :* Group Welcome\n*Status :* ON\n*Message :* ${next.text}`)
      await reactAfterReply(react, '✅', sent)
      return
    }
    if (lower === 'off' || lower === 'disable') {
      groupGuardStore.setWelcome(jid, { enabled: false })
      const sent = await reply('*Setting :* Group Welcome\n*Status :* OFF')
      await reactAfterReply(react, '✅', sent)
      return
    }
    const next = groupGuardStore.setWelcome(jid, { enabled: true, text: rawText })
    const sent = await reply(`*Setting :* Group Welcome\n*Status :* ON\n*Message :* ${next.text}`)
    await reactAfterReply(react, '✅', sent)
  } },

  // ---------- Utility Commands ----------
  { name: 'tomp3', aliases: ['mp4tomp3', 'mp42mp3', 'mp3', 'toaudio', 'convertmp3'], category: 'Utility', description: 'Convert MP4 / video to MP3 audio', run: async ({ sock, jid, message, reply, react = noopReact, downloadMediaMessage, logger, config }) => {
    const target = getMediaTarget(message, jid)
    const c = target.content
    const isVideo = Boolean(c.videoMessage || c.ptvMessage || c.documentMessage?.mimetype?.startsWith('video/'))
    if (!isVideo) {
      return reply('*Error :* Please send or reply to an MP4 / video.\n*Usage :* ' + config.prefix + 'tomp3')
    }
    await react('⏳')
    try {
      const buffer = await downloadMediaMessage(target, 'buffer', {}, { logger, reuploadRequest: sock?.updateMediaMessage })
      if (!buffer?.length) throw new Error('Could not download video.')
      if (buffer.length > MAX_CONVERTER_INPUT_BYTES) throw new Error('File exceeds 50 MB limit.')
      const mp3 = await convertToMp3(buffer, '.mp4')
      const rawName = c.documentMessage?.fileName || 'converted'
      const baseName = rawName.replace(/\.[^.]+$/, '') || 'converted'
      await reply({ audio: mp3, mimetype: 'audio/mpeg', fileName: `${baseName}.mp3` })
      await react('✅')
    } catch (err) {
      await react('❌')
      await reply('*Error :* ' + (err?.message || 'Could not convert video to MP3.'))
    }
  } },

  { name: 'mutevideo', aliases: ['mutevid', 'removeaudio', 'noaudio'], category: 'Utility', description: 'Remove audio from a video and return silent MP4', run: async ({ sock, jid, message, reply, react = noopReact, downloadMediaMessage, logger, config }) => {
    const target = getMediaTarget(message, jid)
    const c = target.content
    const isVideo = Boolean(c.videoMessage || c.ptvMessage || c.documentMessage?.mimetype?.startsWith('video/'))
    if (!isVideo) {
      return reply('*Error :* Please send or reply to a video.\n*Usage :* ' + config.prefix + 'mutevideo')
    }
    await react('⏳')
    try {
      const buffer = await downloadMediaMessage(target, 'buffer', {}, { logger, reuploadRequest: sock?.updateMediaMessage })
      if (!buffer?.length) throw new Error('Could not download video.')
      if (buffer.length > MAX_CONVERTER_INPUT_BYTES) throw new Error('File exceeds 50 MB limit.')
      const muted = await muteVideoBuffer(buffer, '.mp4')
      const sent = await reply({ video: muted, mimetype: 'video/mp4', caption: '*Status :* Audio Removed (Silent Video)' })
      await reactAfterReply(react, '✅', sent)
    } catch (err) {
      await react('❌')
      await reply('*Error :* ' + (err?.message || 'Could not mute video.'))
    }
  } },

  { name: 'extractaudio', aliases: ['vid2vc', 'videotovoice', 'extaudio'], category: 'Utility', description: 'Convert a video into a WhatsApp voice note (PTT)', run: async ({ sock, jid, message, reply, react = noopReact, downloadMediaMessage, logger, config }) => {
    const target = getMediaTarget(message, jid)
    const c = target.content
    const isVideo = Boolean(c.videoMessage || c.ptvMessage || c.documentMessage?.mimetype?.startsWith('video/'))
    if (!isVideo) {
      return reply('*Error :* Please send or reply to a video.\n*Usage :* ' + config.prefix + 'extractaudio')
    }
    await react('⏳')
    try {
      const buffer = await downloadMediaMessage(target, 'buffer', {}, { logger, reuploadRequest: sock?.updateMediaMessage })
      if (!buffer?.length) throw new Error('Could not download video.')
      if (buffer.length > MAX_CONVERTER_INPUT_BYTES) throw new Error('File exceeds 50 MB limit.')
      const ogg = await convertToVoiceNote(buffer, '.mp4')
      await reply({ audio: ogg, mimetype: 'audio/ogg; codecs=opus', ptt: true })
      await react('✅')
    } catch (err) {
      await react('❌')
      await reply('*Error :* ' + (err?.message || 'Could not extract voice note from video.'))
    }
  } },

  { name: 'img2pdf', aliases: ['topdf', 'imagetopdf'], category: 'Utility', description: 'Convert photo(s) to a PDF document (single or add/make)', run: async ({ sock, jid, message, args = [], reply, react = noopReact, downloadMediaMessage, logger, config }) => {
    const sub = (args[0] || '').toLowerCase()
    const usage =
      '*Usage :*\n' +
      `${config.prefix}img2pdf _(reply to 1 photo)_\n` +
      `${config.prefix}img2pdf add _(queue multiple photos)_\n` +
      `${config.prefix}img2pdf make _(build PDF from queue)_\n` +
      `${config.prefix}img2pdf clear`

    if (sub === 'clear' || sub === 'reset') {
      pdfQueues.delete(jid)
      const sent = await reply('*Action :* PDF photo queue cleared.')
      await reactAfterReply(react, '✅', sent)
      return
    }
    if (sub === 'make' || sub === 'done' || sub === 'build') {
      const queued = pdfQueues.get(jid) || []
      if (!queued.length) {
        return reply(`*Error :* No photos in queue.\n\n${usage}`)
      }
      await react('⏳')
      try {
        const pdf = await imagesToPdfBuffer(queued)
        pdfQueues.delete(jid)
        const sent = await reply({ document: pdf, mimetype: 'application/pdf', fileName: `images-${Date.now()}.pdf`, caption: `*Pages :* ${queued.length}` })
        await reactAfterReply(react, '✅', sent)
      } catch (err) {
        await react('❌')
        await reply('*Error :* ' + (err?.message || 'Could not create PDF.'))
      }
      return
    }

    const target = getMediaTarget(message, jid)
    const c = target.content
    const isImage = Boolean(c.imageMessage || c.documentMessage?.mimetype?.startsWith('image/'))
    if (!isImage) {
      return reply(`*Error :* Please send or reply to a photo.\n\n${usage}`)
    }
    await react('⏳')
    try {
      const buffer = await downloadMediaMessage(target, 'buffer', {}, { logger, reuploadRequest: sock?.updateMediaMessage })
      if (!buffer?.length) throw new Error('Could not download photo.')
      if (sub === 'add') {
        const list = pdfQueues.get(jid) || []
        if (list.length >= 25) throw new Error('Maximum 25 photos per PDF queue.')
        list.push(buffer)
        pdfQueues.set(jid, list)
        const sent = await reply(`*Action :* Photo Added to PDF Queue\n*Total :* ${list.length}\nUse *${config.prefix}img2pdf make* when ready.`)
        await reactAfterReply(react, '✅', sent)
        return
      }
      const pdf = await imagesToPdfBuffer([buffer])
      const sent = await reply({ document: pdf, mimetype: 'application/pdf', fileName: `image-${Date.now()}.pdf`, caption: '*Pages :* 1' })
      await reactAfterReply(react, '✅', sent)
    } catch (err) {
      await react('❌')
      await reply('*Error :* ' + (err?.message || 'Could not convert photo to PDF.'))
    }
  } },

  { name: 'jid', aliases: ['channeljid', 'cjid', 'getjid'], category: 'Utility', description: 'Get JID of a WhatsApp channel or chat', run: async ({ sock, jid, message, args = [], reply, react = noopReact, getCachedMessage, config }) => {
    const quoted = getQuotedTarget(message, jid)
    const msgCtx = extractContextInfo(message)
    const quotedCtx = quoted?.rawContent ? extractContextInfo({ message: quoted.rawContent }) : null
    const cachedMsg = (!quotedCtx?.forwardedNewsletterMessageInfo && getCachedMessage && quoted?.key?.id)
      ? getCachedMessage(quoted.key.remoteJid, quoted.key.id)
      : null
    const cachedCtx = cachedMsg ? extractContextInfo(cachedMsg) : null
    const fwdInfo = msgCtx?.forwardedNewsletterMessageInfo || quotedCtx?.forwardedNewsletterMessageInfo || cachedCtx?.forwardedNewsletterMessageInfo
    const textCandidate = (args.join(' ').trim() || getText(quoted?.content || {})).trim()
    const urlMatch = textCandidate.match(/https?:\/\/(?:www\.)?whatsapp\.com\/channel\/[A-Za-z0-9]+/i)
    const channelLink = urlMatch ? parseChannelUrl(urlMatch[0]) : null

    if (channelLink) {
      await react('⏳')
      try {
        const meta = await sock.newsletterMetadata('invite', channelLink.code)
        if (!meta?.id || !/^\d+@newsletter$/.test(meta.id)) {
          throw new Error('Could not find channel JID from that link.')
        }
        const name = meta.name || 'WhatsApp Channel'
        await reply(`*Type :* Channel\n*Name :* ${name}\n*JID :* ${meta.id}`)
        await react('✅')
      } catch (err) {
        await react('❌')
        await reply('*Error :* ' + (err?.message || 'Could not fetch channel JID.'))
      }
      return
    }

    if (fwdInfo?.newsletterJid) {
      const name = fwdInfo.newsletterName || 'WhatsApp Channel'
      await reply(`*Type :* Channel\n*Name :* ${name}\n*JID :* ${fwdInfo.newsletterJid}`)
      await react('✅')
      return
    }

    if (jid?.endsWith('@newsletter')) {
      await reply(`*Type :* Channel\n*JID :* ${jid}`)
      await react('✅')
      return
    }

    const chatType = jid?.endsWith('@g.us') ? 'Group' : 'Chat'
    await reply(`*Type :* ${chatType}\n*JID :* ${jid}\n*Channel Tip :* Send ${config.prefix}jid <channel link> or reply to a forwarded channel post.`)
    await react('✅')
  } }
]

export const commands = new Map()
for (const command of list) {
  commands.set(command.name, command)
  for (const alias of command.aliases || []) commands.set(alias, command)
}
