// Always-on Anti-Delete and Anti-ViewOnce for text, media, documents, and WhatsApp Status (status@broadcast).
// Compatible with Baileys v7 (including @lid JIDs and status@broadcast revokes).

import { downloadContentFromMessage } from '@whiskeysockets/baileys'
import { hasViewOnceWrapper } from './general-tools.js'

const REVOKE_TYPE = 0
const REVOKE_STUB_TYPE = 1
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000
const DEFAULT_MAX_MESSAGES = 2000
const DEFAULT_MAX_HANDLED = 1000
const DEFAULT_MAX_STATUS_FILE_BYTES = 8 * 1024 * 1024
const DEFAULT_MAX_MEDIA_CACHE_BYTES = 48 * 1024 * 1024

export function toTimestampMs(value) {
  if (value === null || value === undefined) return 0
  let num
  if (typeof value === 'object') {
    if (typeof value.toNumber === 'function') num = value.toNumber()
    else if (typeof value.low === 'number') num = value.low
    else num = Number(value)
  } else {
    num = Number(value)
  }
  if (!Number.isFinite(num) || num <= 0) return 0
  return num < 1e12 ? num * 1000 : num
}

export function unwrapFullMessage(message) {
  let current = message
  for (let i = 0; i < 8 && current; i++) {
    const next =
      current.ephemeralMessage?.message ||
      current.viewOnceMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.viewOnceMessageV2Extension?.message ||
      current.documentWithCaptionMessage?.message ||
      current.deviceSentMessage?.message ||
      current.editedMessage?.message?.protocolMessage?.editedMessage ||
      current.editedMessage?.message
    if (!next) break
    current = next
  }
  return current || {}
}

export function isRevokeProtocol(protocolMessage) {
  if (!protocolMessage || !protocolMessage.key?.id) return false
  return protocolMessage.type === REVOKE_TYPE || protocolMessage.type === 'REVOKE'
}

export function extractRevokeTarget(message) {
  if (!message?.message) return null
  const content = unwrapFullMessage(message.message)
  const proto = content.protocolMessage || message.message.protocolMessage
  if (!isRevokeProtocol(proto)) return null
  const remoteJid = proto.key.remoteJid || message.key?.remoteJid
  const id = proto.key.id
  if (!remoteJid || !id) return null
  return {
    remoteJid,
    id,
    participant: proto.key.participant || message.key?.participant,
    fromMe: Boolean(proto.key.fromMe ?? message.key?.fromMe)
  }
}

export function resolveSender(msg) {
  const key = msg?.key || {}
  const remoteJid = key.remoteJid || ''
  const isStatus = remoteJid === 'status@broadcast'
  const isGroup = remoteJid.endsWith('@g.us')

  const raw =
    (isGroup || isStatus
      ? (key.participantAlt || key.participant)
      : (key.remoteJidAlt || key.remoteJid)) ||
    key.participant ||
    remoteJid

  if (!raw) return { jid: '', label: 'Unknown', mention: null }

  const isLid = raw.endsWith('@lid')
  const userPart = raw.split('@')[0].split(':')[0]
  if (isLid) {
    return {
      jid: `${userPart}@lid`,
      label: msg?.pushName || `@${userPart}`,
      mention: `${userPart}@lid`
    }
  }
  const jid = `${userPart}@s.whatsapp.net`
  return {
    jid,
    label: `@${userPart}`,
    mention: jid
  }
}

function getOwnJid(sock) {
  const raw = sock?.user?.id
  if (!raw) return ''
  const userPart = raw.split('@')[0].split(':')[0]
  return userPart ? `${userPart}@s.whatsapp.net` : ''
}

function getFileLength(media) {
  if (!media?.fileLength) return 0
  if (typeof media.fileLength === 'object' && typeof media.fileLength.toNumber === 'function') {
    return media.fileLength.toNumber()
  }
  const n = Number(media.fileLength)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function describeMessage(content, isStatus) {
  if (content.imageMessage) {
    return {
      kind: 'image',
      typeLabel: isStatus ? 'Status Photo' : 'Photo',
      text: content.imageMessage.caption || '',
      media: content.imageMessage
    }
  }
  if (content.videoMessage || content.ptvMessage) {
    const media = content.videoMessage || content.ptvMessage
    return {
      kind: 'video',
      typeLabel: isStatus ? 'Status Video' : (content.ptvMessage ? 'Video Note' : 'Video'),
      text: media.caption || '',
      media
    }
  }
  if (content.audioMessage) {
    const ptt = Boolean(content.audioMessage.ptt)
    return {
      kind: 'audio',
      typeLabel: isStatus ? 'Status Audio' : (ptt ? 'Voice Note' : 'Audio'),
      text: '',
      media: content.audioMessage,
      ptt
    }
  }
  if (content.documentMessage) {
    const doc = content.documentMessage
    return {
      kind: 'document',
      typeLabel: 'Document',
      text: doc.caption || doc.fileName || '',
      media: doc,
      fileName: doc.fileName || 'document',
      mimetype: doc.mimetype || 'application/octet-stream'
    }
  }
  if (content.stickerMessage) {
    return {
      kind: 'sticker',
      typeLabel: 'Sticker',
      text: '',
      media: content.stickerMessage
    }
  }
  if (content.contactMessage) {
    return {
      kind: 'contact',
      typeLabel: 'Contact',
      text: content.contactMessage.displayName || '',
      media: content.contactMessage
    }
  }
  if (content.contactsArrayMessage) {
    return {
      kind: 'contacts',
      typeLabel: 'Contacts',
      text: (content.contactsArrayMessage.contacts || []).map(c => c.displayName).filter(Boolean).join(', '),
      media: content.contactsArrayMessage
    }
  }
  if (content.locationMessage || content.liveLocationMessage) {
    const loc = content.locationMessage || content.liveLocationMessage
    return {
      kind: 'location',
      typeLabel: content.liveLocationMessage ? 'Live Location' : 'Location',
      text: loc.name || loc.address || '',
      media: loc
    }
  }
  const text = content.conversation || content.extendedTextMessage?.text || ''
  return {
    kind: 'text',
    typeLabel: isStatus ? 'Text Status' : 'Text Message',
    text,
    media: null
  }
}

function formatTime(ms, timezone) {
  try {
    return new Date(ms).toLocaleTimeString('en-US', {
      timeZone: timezone || 'Asia/Karachi',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    })
  } catch {
    return new Date(ms).toISOString().slice(11, 16)
  }
}

function isIgnorableJid(jid) {
  if (!jid) return true
  if (jid === 'status@broadcast') return false
  return jid.endsWith('@broadcast') || jid.endsWith('@newsletter')
}

export function extractEditTarget(message) {
  const raw = message?.message
  if (!raw) return null
  const proto =
    raw.editedMessage?.message?.protocolMessage ||
    (raw.protocolMessage?.type === 14 || raw.protocolMessage?.type === 'MESSAGE_EDIT' ? raw.protocolMessage : null) ||
    raw.ephemeralMessage?.message?.editedMessage?.message?.protocolMessage
  if (!proto || !proto.key?.id || !proto.editedMessage) return null
  const isEditType = proto.type === 14 || proto.type === 'MESSAGE_EDIT' || proto.type === undefined
  if (!isEditType) return null
  return {
    remoteJid: proto.key.remoteJid || message.key?.remoteJid,
    id: proto.key.id,
    participant: proto.key.participant || message.key?.participant,
    fromMe: Boolean(proto.key.fromMe ?? message.key?.fromMe),
    editedMessage: proto.editedMessage
  }
}

export function createAntiDelete({
  startedAt = Date.now(),
  timezone = 'Asia/Karachi',
  logger,
  downloadMedia,
  downloadContent = downloadContentFromMessage,
  isBotMessage = () => false,
  isAntiEditEnabled = () => false,
  sendToSelf = (sock, jid, content) => sock.sendMessage(jid, content),
  now = Date.now,
  ttlMs = DEFAULT_TTL_MS,
  maxMessages = DEFAULT_MAX_MESSAGES,
  maxHandled = DEFAULT_MAX_HANDLED,
  maxStatusFileBytes = DEFAULT_MAX_STATUS_FILE_BYTES,
  maxMediaCacheBytes = DEFAULT_MAX_MEDIA_CACHE_BYTES
} = {}) {
  const byKey = new Map()
  const byId = new Map()
  const handled = new Set()
  const handledViewOnce = new Set()
  const handledEdits = new Set()
  const mediaCache = new Map()
  const groupNames = new Map()
  let mediaCacheBytes = 0

  function makeKey(remoteJid, id) {
    return `${remoteJid || ''}::${id || ''}`
  }

  function evictMedia(key) {
    const entry = mediaCache.get(key)
    if (!entry) return
    mediaCacheBytes -= entry.byteLength
    mediaCache.delete(key)
  }

  function cacheMediaBuffer(key, buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return
    if (buffer.length > maxStatusFileBytes || buffer.length > maxMediaCacheBytes) return
    evictMedia(key)
    while (mediaCacheBytes + buffer.length > maxMediaCacheBytes && mediaCache.size > 0) {
      const oldestKey = mediaCache.keys().next().value
      evictMedia(oldestKey)
    }
    mediaCache.set(key, buffer)
    mediaCacheBytes += buffer.length
  }

  function prune() {
    const cutoff = now() - ttlMs
    for (const [k, entry] of byKey) {
      if (entry.cachedAt < cutoff || byKey.size > maxMessages) {
        byKey.delete(k)
        if (byId.get(entry.id) === k) byId.delete(entry.id)
        evictMedia(k)
      } else {
        break
      }
    }
    while (handled.size > maxHandled) {
      handled.delete(handled.values().next().value)
    }
    while (handledViewOnce.size > maxHandled) {
      handledViewOnce.delete(handledViewOnce.values().next().value)
    }
    while (handledEdits.size > maxHandled) {
      handledEdits.delete(handledEdits.values().next().value)
    }
  }

  function record(sock, message) {
    const jid = message?.key?.remoteJid
    const id = message?.key?.id
    if (!jid || !id || !message.message || isIgnorableJid(jid)) return false
    if (isBotMessage(id)) return false

    const content = unwrapFullMessage(message.message)
    if (!Object.keys(content).length) return false
    // Do not cache protocol/control messages themselves
    if (content.protocolMessage && !content.editedMessage) return false
    if (content.reactionMessage) return false

    const storeKey = makeKey(jid, id)
    if (byKey.has(storeKey)) byKey.delete(storeKey)
    byKey.set(storeKey, { id, jid, message, cachedAt: now() })
    byId.set(id, storeKey)
    prune()

    // Proactively cache small status media so delete/expiry never loses the bytes.
    if (jid === 'status@broadcast' && downloadMedia) {
      const info = describeMessage(content, true)
      if (['image', 'video', 'audio', 'document'].includes(info.kind)) {
        const size = getFileLength(info.media)
        if (size === 0 || size <= maxStatusFileBytes) {
          Promise.resolve(
            downloadMedia(message, 'buffer', {}, { logger, reuploadRequest: sock?.updateMediaMessage })
          ).then(buf => {
            if (byKey.has(storeKey) && Buffer.isBuffer(buf)) cacheMediaBuffer(storeKey, buf)
          }).catch(() => { /* fallback to on-revoke download */ })
        }
      }
    }

    return true
  }

  function lookup(target) {
    const exactKey = makeKey(target.remoteJid, target.id)
    if (byKey.has(exactKey)) return { storeKey: exactKey, entry: byKey.get(exactKey) }
    const fallbackKey = byId.get(target.id)
    if (fallbackKey && byKey.has(fallbackKey)) return { storeKey: fallbackKey, entry: byKey.get(fallbackKey) }
    return null
  }

  async function getChatName(sock, remoteJid) {
    if (remoteJid === 'status@broadcast') return 'WhatsApp Status'
    if (!remoteJid.endsWith('@g.us')) return 'Private Chat'
    const cached = groupNames.get(remoteJid)
    if (cached && now() - cached.at < 10 * 60 * 1000) return cached.name
    try {
      const meta = await sock.groupMetadata(remoteJid)
      const name = meta?.subject || 'Group'
      groupNames.set(remoteJid, { name, at: now() })
      return name
    } catch {
      return 'Group'
    }
  }

  async function recover(sock, target) {
    if (!target?.id || !target?.remoteJid) return false
    if (isIgnorableJid(target.remoteJid)) return false

    const dedupeKey = makeKey(target.remoteJid, target.id)
    if (handled.has(dedupeKey)) return false

    const found = lookup(target)
    if (!found) return false

    const deletedMsg = found.entry.message
    const msgTime = toTimestampMs(deletedMsg.messageTimestamp)
    if (msgTime && msgTime < startedAt - 10_000) return false

    const myJid = getOwnJid(sock)
    if (!myJid) return false

    handled.add(dedupeKey)
    if (found.storeKey !== dedupeKey) handled.add(found.storeKey)
    prune()

    const remoteJid = deletedMsg.key?.remoteJid || target.remoteJid
    const isStatus = remoteJid === 'status@broadcast'
    const content = unwrapFullMessage(deletedMsg.message)
    const info = describeMessage(content, isStatus)
    const sender = resolveSender(deletedMsg)
    const chatName = await getChatName(sock, remoteJid)
    const time = formatTime(msgTime || now(), timezone)
    const pushName = deletedMsg.pushName && sender.label !== deletedMsg.pushName ? deletedMsg.pushName : ''
    const mentions = sender.mention ? [sender.mention] : undefined

    const bodyLines = [
      '❖ ── ✦ 𝐀𝐍𝐓𝐈 𝐃𝐄𝐋𝐄𝐓𝐄 ✦ ── ❖',
      '',
      `👤 *Sender :* ${sender.label}`,
      ...(pushName ? [`🏷️ *Name :* ${pushName}`] : []),
      `📍 *Chat :* ${chatName}`,
      `🕰️ *Time :* ${time}`,
      `📦 *Type :* ${info.typeLabel}`
    ]
    if (info.text) {
      bodyLines.push('', '❖ ── ✦ 𝐌𝐄𝐒𝐒𝐀𝐆𝐄 ✦ ── ❖', `💬 ${info.text}`)
    } else if (info.kind === 'text') {
      bodyLines.push('', '❖ ── ✦ 𝐌𝐄𝐒𝐒𝐀𝐆𝐄 ✦ ── ❖', '💬 [Empty message]')
    }
    const caption = bodyLines.join('\n')

    const getBuffer = async () => {
      const cached = mediaCache.get(found.storeKey)
      if (cached) return cached
      if (!downloadMedia) return null
      return downloadMedia(deletedMsg, 'buffer', {}, { logger, reuploadRequest: sock?.updateMediaMessage })
    }

    try {
      if (info.kind === 'image') {
        const buffer = await getBuffer()
        if (buffer) {
          await sendToSelf(sock, myJid, { image: buffer, caption, mentions })
        } else {
          await sendToSelf(sock, myJid, { text: caption + '\n\n⚠️ [Image could not be downloaded]', mentions })
        }
      } else if (info.kind === 'video') {
        const buffer = await getBuffer()
        if (buffer) {
          await sendToSelf(sock, myJid, { video: buffer, caption, mimetype: info.media?.mimetype || 'video/mp4', mentions })
        } else {
          await sendToSelf(sock, myJid, { text: caption + '\n\n⚠️ [Video could not be downloaded]', mentions })
        }
      } else if (info.kind === 'document') {
        const buffer = await getBuffer()
        if (buffer) {
          await sendToSelf(sock, myJid, { document: buffer, mimetype: info.mimetype, fileName: info.fileName, caption, mentions })
        } else {
          await sendToSelf(sock, myJid, { text: caption + '\n\n⚠️ [Document could not be downloaded]', mentions })
        }
      } else if (info.kind === 'audio') {
        await sendToSelf(sock, myJid, { text: caption, mentions })
        const buffer = await getBuffer()
        if (buffer) {
          await sendToSelf(sock, myJid, { audio: buffer, mimetype: info.media?.mimetype || 'audio/ogg; codecs=opus', ptt: info.ptt })
        }
      } else if (info.kind === 'sticker') {
        await sendToSelf(sock, myJid, { text: caption, mentions })
        const buffer = await getBuffer()
        if (buffer) {
          await sendToSelf(sock, myJid, { sticker: buffer })
        }
      } else if (info.kind === 'contact') {
        await sendToSelf(sock, myJid, { text: caption, mentions })
        await sendToSelf(sock, myJid, { contacts: { displayName: info.media.displayName || 'Contact', contacts: [{ vcard: info.media.vcard }] } })
      } else if (info.kind === 'contacts') {
        await sendToSelf(sock, myJid, { text: caption, mentions })
        const list = (info.media.contacts || []).map(c => ({ displayName: c.displayName, vcard: c.vcard }))
        if (list.length) await sendToSelf(sock, myJid, { contacts: { displayName: `${list.length} Contacts`, contacts: list } })
      } else if (info.kind === 'location') {
        await sendToSelf(sock, myJid, { text: caption, mentions })
        await sendToSelf(sock, myJid, {
          location: {
            degreesLatitude: info.media.degreesLatitude,
            degreesLongitude: info.media.degreesLongitude,
            name: info.media.name,
            address: info.media.address
          }
        })
      } else {
        await sendToSelf(sock, myJid, { text: caption, mentions })
      }
      return true
    } finally {
      evictMedia(found.storeKey)
      byKey.delete(found.storeKey)
      if (byId.get(target.id) === found.storeKey) byId.delete(target.id)
    }
  }

  async function handleViewOnce(sock, message) {
    const remoteJid = message?.key?.remoteJid
    const id = message?.key?.id
    if (!remoteJid || !id || !message?.message) return false
    if (message.key.fromMe || isBotMessage(id)) return false
    if (remoteJid === 'status@broadcast' || isIgnorableJid(remoteJid)) return false
    if (!hasViewOnceWrapper(message.message)) return false

    const dedupeKey = makeKey(remoteJid, id)
    if (handledViewOnce.has(dedupeKey)) return false

    const msgTime = toTimestampMs(message.messageTimestamp)
    if (msgTime && msgTime < startedAt - 10_000) return false

    const content = unwrapFullMessage(message.message)
    let picked = null
    if (content?.imageMessage) {
      picked = { key: 'imageMessage', type: 'image', typeLabel: 'View-Once Photo', obj: content.imageMessage }
    } else if (content?.videoMessage) {
      picked = { key: 'videoMessage', type: 'video', typeLabel: 'View-Once Video', obj: content.videoMessage }
    } else if (content?.audioMessage) {
      picked = {
        key: 'audioMessage',
        type: 'audio',
        typeLabel: content.audioMessage.ptt ? 'View-Once Voice Note' : 'View-Once Audio',
        obj: content.audioMessage
      }
    }
    if (!picked) return false
    const { key: mediaKey, type: mediaType, typeLabel, obj: mediaObj } = picked
    if (!((mediaObj.url || mediaObj.directPath) && mediaObj.mediaKey && mediaObj.mediaKey.length > 0)) return false

    const myJid = getOwnJid(sock)
    if (!myJid) return false

    handledViewOnce.add(dedupeKey)
    prune()

    const sender = resolveSender(message)
    const chatName = await getChatName(sock, remoteJid)
    const time = formatTime(msgTime || now(), timezone)
    const pushName = message.pushName && sender.label !== message.pushName ? message.pushName : ''
    const mentions = sender.mention ? [sender.mention] : undefined

    const bodyLines = [
      '❖ ── ✦ 𝐕𝐈𝐄𝐖𝐎𝐍𝐂𝐄 ✦ ── ❖',
      '',
      `👤 *Sender :* ${sender.label}`,
      ...(pushName ? [`🏷️ *Name :* ${pushName}`] : []),
      `📍 *Chat :* ${chatName}`,
      `🕰️ *Time :* ${time}`,
      `📦 *Type :* ${typeLabel}`
    ]
    if (mediaObj.caption) {
      bodyLines.push('', '❖ ── ✦ 𝐂𝐀𝐏𝐓𝐈𝐎𝐍 ✦ ── ❖', `💬 ${mediaObj.caption}`)
    }
    const caption = bodyLines.join('\n')

    let buffer = null
    try {
      const stream = await downloadContent(mediaObj, mediaType)
      const chunks = []
      for await (const chunk of stream) chunks.push(chunk)
      buffer = Buffer.concat(chunks)
    } catch {
      if (downloadMedia) {
        try {
          buffer = await downloadMedia(
            { key: message.key, message: { [mediaKey]: mediaObj } },
            'buffer',
            {},
            { logger, reuploadRequest: sock?.updateMediaMessage }
          )
        } catch { buffer = null }
      }
    }

    if (mediaKey === 'imageMessage') {
      if (buffer?.length) {
        await sendToSelf(sock, myJid, { image: buffer, caption, mimetype: mediaObj.mimetype || 'image/jpeg', mentions }, 'viewonce')
      } else {
        await sendToSelf(sock, myJid, { text: caption + '\n\n⚠️ [View-once photo could not be downloaded]', mentions }, 'viewonce')
      }
    } else if (mediaKey === 'videoMessage') {
      if (buffer?.length) {
        await sendToSelf(sock, myJid, { video: buffer, caption, mimetype: mediaObj.mimetype || 'video/mp4', mentions }, 'viewonce')
      } else {
        await sendToSelf(sock, myJid, { text: caption + '\n\n⚠️ [View-once video could not be downloaded]', mentions }, 'viewonce')
      }
    } else {
      await sendToSelf(sock, myJid, { text: caption, mentions }, 'viewonce')
      if (buffer?.length) {
        await sendToSelf(sock, myJid, { audio: buffer, mimetype: mediaObj.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(mediaObj.ptt) }, 'viewonce')
      }
    }
    return true
  }

  async function handleEdit(sock, message) {
    const edit = extractEditTarget(message)
    if (!edit || !edit.remoteJid || !edit.id) return false
    if (edit.fromMe || message.key?.fromMe) return false
    if (edit.remoteJid === 'status@broadcast' || isIgnorableJid(edit.remoteJid)) return false

    const newContent = unwrapFullMessage(edit.editedMessage)
    const newInfo = describeMessage(newContent, false)
    const newText = newInfo.text || ''
    const dedupeKey = `${makeKey(edit.remoteJid, edit.id)}::${newText}`

    const found = lookup(edit)
    const oldContent = found ? unwrapFullMessage(found.entry.message.message) : null
    const oldInfo = oldContent ? describeMessage(oldContent, false) : null
    const oldText = oldInfo?.text || ''

    // Update cached entry to newest edited text so future edits diff properly.
    if (found) {
      found.entry.message = { ...found.entry.message, message: edit.editedMessage }
    }

    if (!isAntiEditEnabled()) return false
    if (handledEdits.has(dedupeKey)) return false
    if (!oldText && !newText) return false
    if (oldText && oldText === newText) return false

    const myJid = getOwnJid(sock)
    if (!myJid) return false

    handledEdits.add(dedupeKey)
    prune()

    const senderMsg = found?.entry.message || message
    const sender = resolveSender(senderMsg)
    const chatName = await getChatName(sock, edit.remoteJid)
    const time = formatTime(toTimestampMs(message.messageTimestamp) || now(), timezone)
    const pushName = senderMsg.pushName && sender.label !== senderMsg.pushName ? senderMsg.pushName : ''
    const mentions = sender.mention ? [sender.mention] : undefined

    const lines = [
      '❖ ── ✦ 𝐀𝐍𝐓𝐈 𝐄𝐃𝐈𝐓 ✦ ── ❖',
      '',
      `👤 *Sender :* ${sender.label}`,
      ...(pushName ? [`🏷️ *Name :* ${pushName}`] : []),
      `📍 *Chat :* ${chatName}`,
      `🕰️ *Time :* ${time}`,
      '',
      '❖ ── ✦ 𝐎𝐋𝐃 𝐌𝐒𝐆 ✦ ── ❖',
      `💬 ${oldText || '[Not cached]'}`,
      '',
      '❖ ── ✦ 𝐍𝐄𝐖 𝐌𝐒𝐆 ✦ ── ❖',
      `💬 ${newText || '[Empty]'}`
    ]
    await sendToSelf(sock, myJid, { text: lines.join('\n'), mentions }, 'antiedit')
    return true
  }

  async function handleUpsert(sock, message) {
    if (!message?.key?.id || isBotMessage(message.key.id)) return false
    const revoke = extractRevokeTarget(message)
    if (revoke) return recover(sock, revoke)
    const edit = extractEditTarget(message)
    if (edit) return handleEdit(sock, message)
    record(sock, message)
    if (hasViewOnceWrapper(message.message)) {
      return handleViewOnce(sock, message)
    }
    return false
  }

  async function handleUpdates(sock, updates = []) {
    let recovered = 0
    for (const item of updates) {
      const key = item?.key
      const update = item?.update || {}
      if (!key?.id || !key?.remoteJid) continue

      const protoTarget = update.message?.protocolMessage
        ? extractRevokeTarget({ key, message: update.message })
        : null

      const isRevoke =
        Boolean(protoTarget) ||
        update.message === null ||
        update.messageStubType === REVOKE_STUB_TYPE ||
        update.messageStubType === 'REVOKE'

      if (!isRevoke) continue
      const target = protoTarget || {
        remoteJid: key.remoteJid,
        id: key.id,
        participant: key.participant,
        fromMe: Boolean(key.fromMe)
      }
      if (await recover(sock, target)) recovered++
    }
    return recovered
  }

  function getMessage(remoteJid, id) {
    if (!id) return undefined
    const exact = byKey.get(makeKey(remoteJid, id))
    if (exact) return exact.message
    const fallbackKey = byId.get(id)
    if (fallbackKey) return byKey.get(fallbackKey)?.message
    return undefined
  }

  return {
    record,
    handleViewOnce,
    handleUpsert,
    handleUpdates,
    getMessage,
    size: () => byKey.size
  }
}
