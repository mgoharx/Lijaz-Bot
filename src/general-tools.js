import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { writeFile, readFile, unlink } from 'node:fs/promises'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import sharp from 'sharp'
import ffmpegPath from 'ffmpeg-static'
import { unwrapFullMessage } from './anti-delete.js'

const require = createRequire(import.meta.url)
const QRCode = require('qrcode-terminal/vendor/QRCode/index.js')
const QRErrorCorrectLevel = require('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel.js')

const MAX_STICKER_BYTES = 1000 * 1024 // ~1 MB WhatsApp animated sticker limit
export const MAX_CONVERTER_INPUT_BYTES = 50 * 1024 * 1024 // 50 MB safety cap

function runFfmpeg(args, timeoutMs = 45_000) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) return reject(new Error('ffmpeg binary not available.'))
    execFile(ffmpegPath, args, { timeout: timeoutMs, windowsHide: true }, (err, _stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message || 'FFmpeg failed').trim().split('\n').slice(-2).join(' ')
        return reject(new Error(msg || 'FFmpeg failed'))
      }
      resolve()
    })
  })
}

async function withTempFiles(exts, fn) {
  const prefix = join(tmpdir(), `lijaz_${Date.now()}_${randomBytes(4).toString('hex')}`)
  const paths = exts.map((ext, i) => `${prefix}_${i}${ext}`)
  try {
    return await fn(paths)
  } finally {
    await Promise.all(paths.map(p => unlink(p).catch(() => {})))
  }
}

export function extractContextInfo(message) {
  const content = unwrapFullMessage(message?.message)
  return (
    content.extendedTextMessage?.contextInfo ||
    content.imageMessage?.contextInfo ||
    content.videoMessage?.contextInfo ||
    content.audioMessage?.contextInfo ||
    content.documentMessage?.contextInfo ||
    content.stickerMessage?.contextInfo ||
    content.buttonsResponseMessage?.contextInfo ||
    content.listResponseMessage?.contextInfo ||
    null
  )
}

export function getQuotedTarget(message, fallbackJid) {
  const ctx = extractContextInfo(message)
  if (!ctx?.quotedMessage) return null
  return {
    key: {
      remoteJid: ctx.remoteJid || fallbackJid,
      id: ctx.stanzaId || '',
      participant: ctx.participant
    },
    message: ctx.quotedMessage,
    content: unwrapFullMessage(ctx.quotedMessage),
    rawContent: ctx.quotedMessage,
    isStatus: ctx.remoteJid === 'status@broadcast'
  }
}

export function getMediaTarget(message, fallbackJid) {
  const quoted = getQuotedTarget(message, fallbackJid)
  if (quoted && Object.keys(quoted.content).length) return quoted
  const content = unwrapFullMessage(message?.message)
  return {
    key: message?.key || { remoteJid: fallbackJid },
    message: message?.message || {},
    content,
    rawContent: message?.message || {},
    isStatus: false
  }
}

export function hasViewOnceWrapper(rawMessage) {
  if (!rawMessage || typeof rawMessage !== 'object') return false
  const unwrappedEphemeral = rawMessage.ephemeralMessage?.message || rawMessage
  return Boolean(
    unwrappedEphemeral.viewOnceMessage ||
    unwrappedEphemeral.viewOnceMessageV2 ||
    unwrappedEphemeral.viewOnceMessageV2Extension ||
    unwrappedEphemeral.imageMessage?.viewOnce ||
    unwrappedEphemeral.videoMessage?.viewOnce ||
    unwrappedEphemeral.audioMessage?.viewOnce
  )
}

export function getOwnJid(sock) {
  const raw = sock?.user?.id
  if (!raw) return ''
  const userPart = raw.split('@')[0].split(':')[0]
  return userPart ? `${userPart}@s.whatsapp.net` : ''
}

export function normalizeTargetJid(rawPhoneOrJid) {
  if (!rawPhoneOrJid) return ''
  const str = String(rawPhoneOrJid).trim()
  if (str.endsWith('@g.us') || str.endsWith('@lid') || str.endsWith('@s.whatsapp.net')) return str
  const digits = str.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 15) return ''
  return `${digits}@s.whatsapp.net`
}

export async function generateQrPng(text, size = 512) {
  const value = String(text || '').trim()
  if (!value) throw new Error('QR text is empty.')
  if (value.length > 1500) throw new Error('QR text is too long (max 1500 characters).')

  const qr = new QRCode(-1, QRErrorCorrectLevel.M)
  qr.addData(value)
  qr.make()

  const count = qr.getModuleCount()
  const margin = 4
  const total = count + margin * 2
  const rects = []
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) {
        rects.push(`<rect x="${col + margin}" y="${row + margin}" width="1" height="1"/>`)
      }
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><g fill="#000000">${rects.join('')}</g></svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}

// Pure Node.js RIFF/WebP EXIF chunk writer (no node-webpmux dependency required).
export function addWebpExif(webpBuffer, packName = 'Lijaz Bot', emojis = ['🤖']) {
  if (!Buffer.isBuffer(webpBuffer) || webpBuffer.length < 12) return webpBuffer
  if (webpBuffer.subarray(0, 4).toString('ascii') !== 'RIFF' || webpBuffer.subarray(8, 12).toString('ascii') !== 'WEBP') {
    return webpBuffer
  }

  const meta = {
    'sticker-pack-id': randomBytes(16).toString('hex'),
    'sticker-pack-name': String(packName || 'Lijaz Bot').slice(0, 64),
    'sticker-pack-publisher': 'Lijaz Bot',
    emojis: Array.isArray(emojis) && emojis.length ? emojis : ['🤖']
  }
  const jsonBuf = Buffer.from(JSON.stringify(meta), 'utf8')
  const exifHeader = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ])
  const exifPayload = Buffer.concat([exifHeader, jsonBuf])
  exifPayload.writeUInt32LE(jsonBuf.length, 14)

  const chunkHeader = Buffer.alloc(8)
  chunkHeader.write('EXIF', 0, 'ascii')
  chunkHeader.writeUInt32LE(exifPayload.length, 4)
  const pad = exifPayload.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0)
  const exifChunk = Buffer.concat([chunkHeader, exifPayload, pad])

  const chunks = []
  let offset = 12
  while (offset + 8 <= webpBuffer.length) {
    const fourcc = webpBuffer.subarray(offset, offset + 4).toString('ascii')
    const size = webpBuffer.readUInt32LE(offset + 4)
    const totalChunk = 8 + size + (size % 2)
    if (offset + totalChunk > webpBuffer.length) break
    if (fourcc !== 'EXIF') {
      chunks.push(webpBuffer.subarray(offset, offset + totalChunk))
    }
    offset += totalChunk
  }

  // Ensure VP8X header has the EXIF flag (bit 3 = 0x08) set if present.
  const out = chunks.map(c => Buffer.from(c))
  const vp8xIndex = out.findIndex(c => c.subarray(0, 4).toString('ascii') === 'VP8X')
  if (vp8xIndex !== -1 && out[vp8xIndex].length >= 18) {
    out[vp8xIndex][8] = out[vp8xIndex][8] | 0x08
  } else {
    // Minimal VP8X chunk (10-byte payload) declaring 512x512 + EXIF flag.
    const vp8x = Buffer.alloc(18)
    vp8x.write('VP8X', 0, 'ascii')
    vp8x.writeUInt32LE(10, 4)
    vp8x[8] = 0x08 | 0x10 // EXIF + Alpha
    vp8x.writeUIntLE(511, 12, 3)
    vp8x.writeUIntLE(511, 15, 3)
    out.unshift(vp8x)
  }

  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), ...out, exifChunk])
  const riff = Buffer.alloc(8)
  riff.write('RIFF', 0, 'ascii')
  riff.writeUInt32LE(body.length, 4)
  return Buffer.concat([riff, body])
}

export async function imageToStickerWebp(buffer, packName = 'Lijaz Bot') {
  const webp = await sharp(buffer)
    .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 82 })
    .toBuffer()
  return addWebpExif(webp, packName)
}

export async function videoToStickerWebp(buffer, packName = 'Lijaz Bot') {
  return withTempFiles(['.mp4', '.webp', '.webp'], async ([inPath, outPath, fallbackPath]) => {
    await writeFile(inPath, buffer)
    await runFfmpeg([
      '-y', '-i', inPath,
      '-t', '6',
      '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,fps=12,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000',
      '-c:v', 'libwebp', '-preset', 'default', '-loop', '0', '-an', '-vsync', '0',
      '-pix_fmt', 'yuva420p', '-quality', '60', '-compression_level', '6',
      outPath
    ])
    let webp = await readFile(outPath)
    if (webp.length > MAX_STICKER_BYTES) {
      await runFfmpeg([
        '-y', '-i', inPath,
        '-t', '3',
        '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,fps=8,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000',
        '-c:v', 'libwebp', '-preset', 'default', '-loop', '0', '-an', '-vsync', '0',
        '-pix_fmt', 'yuva420p', '-quality', '35', '-compression_level', '6',
        fallbackPath
      ])
      webp = await readFile(fallbackPath)
    }
    return addWebpExif(webp, packName)
  })
}

export async function stickerToMedia(buffer, isAnimated = false) {
  if (!isAnimated) {
    const png = await sharp(buffer).png().toBuffer()
    return { kind: 'image', buffer: png, mimetype: 'image/png' }
  }
  return withTempFiles(['.webp', '.mp4'], async ([inPath, outPath]) => {
    await writeFile(inPath, buffer)
    await runFfmpeg([
      '-y', '-i', inPath,
      '-movflags', '+faststart',
      '-pix_fmt', 'yuv420p',
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-an',
      outPath
    ])
    const mp4 = await readFile(outPath)
    return { kind: 'video', buffer: mp4, mimetype: 'video/mp4' }
  })
}

export async function convertToVoiceNote(buffer, inputExt = '.bin') {
  return withTempFiles([inputExt, '.ogg'], async ([inPath, outPath]) => {
    await writeFile(inPath, buffer)
    await runFfmpeg([
      '-y', '-i', inPath,
      '-vn',
      '-c:a', 'libopus',
      '-b:a', '24k',
      '-vbr', 'on',
      '-compression_level', '10',
      outPath
    ])
    return readFile(outPath)
  })
}

export async function convertToMp3(buffer, inputExt = '.mp4') {
  return withTempFiles([inputExt, '.mp3'], async ([inPath, outPath]) => {
    await writeFile(inPath, buffer)
    await runFfmpeg([
      '-y', '-i', inPath,
      '-vn',
      '-c:a', 'libmp3lame',
      '-b:a', '192k',
      '-ar', '44100',
      outPath
    ])
    return readFile(outPath)
  })
}

export function formatGroupInfo(metadata) {
  const participants = Array.isArray(metadata?.participants) ? metadata.participants : []
  const admins = participants.filter(p => p.admin === 'admin' || p.admin === 'superadmin')
  const created = metadata?.creation
    ? new Date(metadata.creation * 1000).toLocaleDateString('en-US', { timeZone: 'Asia/Karachi' })
    : 'Unknown'

  const lines = [
    `*Name :* ${metadata?.subject || 'Unknown'}`,
    `*ID :* ${metadata?.id || 'Unknown'}`,
    `*Members :* ${participants.length}`,
    `*Admins :* ${admins.length}`,
    `*Created :* ${created}`,
    `*Messages :* ${metadata?.announce ? 'Admins Only' : 'Everyone'}`,
    `*Edit Info :* ${metadata?.restrict ? 'Admins Only' : 'Everyone'}`,
    '',
    `*Description :*`,
    metadata?.desc ? String(metadata.desc).trim() : 'No description'
  ]

  const mentions = []
  if (admins.length) {
    lines.push('', '*Admin List :*')
    admins.forEach((admin, idx) => {
      const raw = admin.phoneNumber || admin.id || ''
      const user = raw.split('@')[0].split(':')[0]
      if (raw) mentions.push(raw)
      lines.push(`${idx + 1}. @${user}`)
    })
  }

  return { text: lines.join('\n'), mentions }
}

const DEFAULT_MODES = { getdp: 'inbox', viewonce: 'inbox' }
const DEFAULT_MODE_FILE = fileURLToPath(new URL('../mode-settings.json', import.meta.url))

export function createModeStore(filePath = DEFAULT_MODE_FILE) {
  function load() {
    try {
      if (!existsSync(filePath)) return { ...DEFAULT_MODES }
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      return {
        getdp: parsed?.getdp === 'chat' ? 'chat' : 'inbox',
        viewonce: parsed?.viewonce === 'chat' ? 'chat' : 'inbox'
      }
    } catch {
      return { ...DEFAULT_MODES }
    }
  }

  function save(data) {
    writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8')
  }

  return {
    get(name) {
      const data = load()
      return data[name] === 'chat' ? 'chat' : 'inbox'
    },
    set(name, mode) {
      const normalized = mode === 'chat' ? 'chat' : 'inbox'
      const data = load()
      data[name] = normalized
      save(data)
      return normalized
    }
  }
}

const DEFAULT_CALL_BLOCK_FILE = fileURLToPath(new URL('../call-block.json', import.meta.url))

export function normalizeCallTarget(raw) {
  if (!raw) return ''
  const str = String(raw).trim()
  if (str.endsWith('@lid')) {
    const user = str.split('@')[0].split(':')[0].replace(/\D/g, '')
    return user ? `${user}@lid` : ''
  }
  const userPart = str.includes('@') ? str.split('@')[0].split(':')[0] : str
  const digits = userPart.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 15) return ''
  return digits
}

export function createCallBlockStore(filePath = DEFAULT_CALL_BLOCK_FILE) {
  function load() {
    try {
      if (!existsSync(filePath)) return []
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string' && item.trim()) : []
    } catch {
      return []
    }
  }

  function save(list) {
    writeFileSync(filePath, JSON.stringify([...new Set(list)], null, 2), 'utf8')
  }

  function addTargets(targets = []) {
    const list = load()
    const set = new Set(list)
    let added = false
    for (const raw of targets) {
      const key = normalizeCallTarget(raw)
      if (key && !set.has(key)) {
        set.add(key)
        added = true
      }
    }
    if (added) save([...set])
    return added
  }

  function removeTargets(targets = []) {
    const list = load()
    const toRemove = new Set(targets.map(normalizeCallTarget).filter(Boolean))
    const next = list.filter(item => !toRemove.has(item))
    const removed = next.length !== list.length
    if (removed) save(next)
    return removed
  }

  function isBlocked(callOrJid) {
    const list = load()
    if (!list.length) return false
    const blocked = new Set(list)
    const candidates = typeof callOrJid === 'string'
      ? [callOrJid]
      : [callOrJid?.from, callOrJid?.callerPn, callOrJid?.callCreatorAlt, callOrJid?.chatId]
    for (const raw of candidates) {
      const key = normalizeCallTarget(raw)
      if (key && blocked.has(key)) return true
      if (typeof raw === 'string' && raw.endsWith('@lid')) {
        const digits = raw.split('@')[0].split(':')[0].replace(/\D/g, '')
        if (digits && blocked.has(digits)) return true
      }
    }
    return false
  }

  return {
    list: () => load(),
    block: (...targets) => addTargets(targets),
    unblock: (...targets) => removeTargets(targets),
    isBlocked
  }
}

export async function muteVideoBuffer(buffer, inputExt = '.mp4') {
  return withTempFiles([inputExt, '.mp4'], async ([inPath, outPath]) => {
    await writeFile(inPath, buffer)
    await runFfmpeg([
      '-y', '-i', inPath,
      '-c:v', 'copy',
      '-an',
      '-movflags', '+faststart',
      outPath
    ], 90_000)
    return readFile(outPath)
  })
}

export async function imagesToPdfBuffer(imageBuffers = []) {
  if (!Array.isArray(imageBuffers) || !imageBuffers.length) {
    throw new Error('No images provided for PDF conversion.')
  }
  const pages = []
  for (const raw of imageBuffers) {
    const img = sharp(raw).rotate()
    const meta = await img.metadata()
    const maxSide = 1600
    const resized = (meta.width > maxSide || meta.height > maxSide)
      ? img.resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
      : img
    const { data, info } = await resized.jpeg({ quality: 88, mozjpeg: false }).toBuffer({ resolveWithObject: true })
    pages.push({ data, width: info.width, height: info.height })
  }

  // Pure Node.js PDF 1.4 writer with embedded JPEG streams (/DCTDecode).
  const chunks = []
  let byteLength = 0
  const offsets = [0]

  const pushStr = (str) => {
    const buf = Buffer.from(str, 'ascii')
    chunks.push(buf)
    byteLength += buf.length
  }
  const pushBuf = (buf) => {
    chunks.push(buf)
    byteLength += buf.length
  }
  const startObj = (num) => {
    offsets[num] = byteLength
    pushStr(`${num} 0 obj\n`)
  }
  const endObj = () => pushStr('\nendobj\n')

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n')

  // Object 1: Catalog, Object 2: Pages
  // Each page uses 3 objects: Page, Content, Image XObject
  const pageObjIds = []
  let nextObjId = 3
  for (const page of pages) {
    page.pageId = nextObjId++
    page.contentId = nextObjId++
    page.imageId = nextObjId++
    pageObjIds.push(page.pageId)
  }

  startObj(1)
  pushStr('<< /Type /Catalog /Pages 2 0 R >>')
  endObj()

  startObj(2)
  pushStr(`<< /Type /Pages /Kids [${pageObjIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>`)
  endObj()

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i]
    const imgName = `/Im${i + 1}`
    const contentStream = `q\n${p.width} 0 0 ${p.height} 0 0 cm\n${imgName} Do\nQ\n`

    startObj(p.pageId)
    pushStr(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.width} ${p.height}] ` +
      `/Resources << /XObject << ${imgName} ${p.imageId} 0 R >> >> /Contents ${p.contentId} 0 R >>`
    )
    endObj()

    startObj(p.contentId)
    pushStr(`<< /Length ${Buffer.byteLength(contentStream, 'ascii')} >>\nstream\n${contentStream}endstream`)
    endObj()

    startObj(p.imageId)
    pushStr(
      `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.data.length} >>\nstream\n`
    )
    pushBuf(p.data)
    pushStr('\nendstream')
    endObj()
  }

  const xrefOffset = byteLength
  const totalObjects = nextObjId
  pushStr(`xref\n0 ${totalObjects}\n`)
  pushStr('0000000000 65535 f \n')
  for (let i = 1; i < totalObjects; i++) {
    const off = String(offsets[i] || 0).padStart(10, '0')
    pushStr(`${off} 00000 n \n`)
  }
  pushStr(`trailer\n<< /Size ${totalObjects} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`)

  return Buffer.concat(chunks)
}

const DEFAULT_ANTI_EDIT_FILE = fileURLToPath(new URL('../anti-edit-settings.json', import.meta.url))

export function createAntiEditStore(filePath = DEFAULT_ANTI_EDIT_FILE) {
  function load() {
    try {
      if (!existsSync(filePath)) return { enabled: false }
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      return { enabled: Boolean(parsed?.enabled) }
    } catch {
      return { enabled: false }
    }
  }
  function save(data) {
    writeFileSync(filePath, JSON.stringify({ enabled: Boolean(data?.enabled) }, null, 2), 'utf8')
  }
  return {
    isEnabled: () => load().enabled,
    setEnabled(val) {
      const enabled = Boolean(val)
      save({ enabled })
      return enabled
    }
  }
}

export function parseScheduleTime(input, nowMs = Date.now(), timezone = 'Asia/Karachi') {
  const str = String(input || '').trim().toLowerCase()
  const rel = str.match(/^(\d+)([smhd])$/)
  if (rel) {
    const amount = Number.parseInt(rel[1], 10)
    const unit = rel[2]
    if (amount <= 0) return null
    const mult = unit === 's' ? 1000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000
    const delayMs = amount * mult
    if (delayMs > 30 * 86_400_000) return null
    return { runAt: nowMs + delayMs, delayMs }
  }
  const clock = str.match(/^([01]?\d|2[0-3]):([0-5]\d)$/)
  if (clock) {
    const targetH = Number.parseInt(clock[1], 10)
    const targetM = Number.parseInt(clock[2], 10)
    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || 'Asia/Karachi',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
    const parts = Object.fromEntries(fmt.formatToParts(new Date(nowMs)).map(p => [p.type, p.value]))
    const curSec = (Number(parts.hour) % 24) * 3600 + Number(parts.minute) * 60 + Number(parts.second)
    const tgtSec = targetH * 3600 + targetM * 60
    let diffSec = tgtSec - curSec
    if (diffSec <= 0) diffSec += 86_400
    const delayMs = diffSec * 1000
    return { runAt: nowMs + delayMs, delayMs }
  }
  return null
}

const DEFAULT_SCHEDULE_FILE = fileURLToPath(new URL('../scheduled-messages.json', import.meta.url))

export function createScheduleManager({ filePath = DEFAULT_SCHEDULE_FILE, now = Date.now, onError = () => {} } = {}) {
  const timers = new Map()
  let sender = null

  function load() {
    try {
      if (!existsSync(filePath)) return []
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      return Array.isArray(parsed) ? parsed.filter(item => item && item.id && item.targetJid && item.text && item.runAt) : []
    } catch {
      return []
    }
  }

  function save(list) {
    writeFileSync(filePath, JSON.stringify(list, null, 2), 'utf8')
  }

  function clearTimer(id) {
    const t = timers.get(id)
    if (t) {
      clearTimeout(t)
      timers.delete(id)
    }
  }

  function arm(item) {
    clearTimer(item.id)
    if (!sender) return
    const delay = Math.max(0, Math.min(item.runAt - now(), 2_147_483_000))
    const timer = setTimeout(async () => {
      timers.delete(item.id)
      const list = load()
      const idx = list.findIndex(x => x.id === item.id)
      if (idx === -1) return
      const [due] = list.splice(idx, 1)
      save(list)
      try {
        await sender(due.targetJid, due.text)
      } catch (err) {
        onError(err)
      }
    }, delay)
    if (typeof timer.unref === 'function') timer.unref()
    timers.set(item.id, timer)
  }

  return {
    setSender(fn) {
      sender = fn
    },
    armAll() {
      for (const item of load()) arm(item)
    },
    schedule({ targetJid, text, runAt }) {
      const list = load()
      const id = String(list.length ? Math.max(...list.map(x => Number(x.id) || 0)) + 1 : 1)
      const entry = { id, targetJid, text: String(text), runAt, createdAt: now() }
      list.push(entry)
      save(list)
      arm(entry)
      return entry
    },
    cancel(id) {
      const targetId = String(id || '').trim()
      const list = load()
      const next = list.filter(item => item.id !== targetId)
      if (next.length === list.length) return false
      clearTimer(targetId)
      save(next)
      return true
    },
    list: () => load()
  }
}

const DEFAULT_BOT_MODE_FILE = fileURLToPath(new URL('../bot-mode.json', import.meta.url))

export function createBotModeStore(filePath = DEFAULT_BOT_MODE_FILE) {
  function load() {
    try {
      if (!existsSync(filePath)) return { mode: 'private' }
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      return { mode: parsed?.mode === 'public' ? 'public' : 'private' }
    } catch {
      return { mode: 'private' }
    }
  }
  function save(mode) {
    writeFileSync(filePath, JSON.stringify({ mode }, null, 2), 'utf8')
  }
  return {
    get: () => load().mode,
    set(value) {
      const mode = value === 'public' ? 'public' : 'private'
      save(mode)
      return mode
    }
  }
}
