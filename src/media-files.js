import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ffmpeg from 'ffmpeg-static'

const MAX_BYTES = 48 * 1024 * 1024
const extensions = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg'
}

export function uploadedMedia(message, content, jid, allowed = ['image', 'video']) {
  const context = content?.extendedTextMessage?.contextInfo
  const quoted = context?.quotedMessage
  const sourceContent = quoted || content
  for (const type of allowed) {
    const document = sourceContent?.documentMessage
    const media = sourceContent?.[type + 'Message'] ||
      (document?.mimetype?.startsWith(type + '/') ? document : null)
    if (!media) continue
    if (Number(media.fileLength || 0) > MAX_BYTES) throw new Error('Media exceeds the 48 MB limit.')
    const source = quoted
      ? { key: { remoteJid: jid, id: context.stanzaId, participant: context.participant }, message: quoted }
      : message
    const mimetype = media.mimetype || ({ image: 'image/jpeg', video: 'video/mp4', audio: 'audio/ogg' })[type]
    return { source, type, mimetype, extension: extensions[mimetype.split(';')[0]] || 'bin' }
  }
  return null
}

export async function readUploadedMedia(media, downloadMediaMessage, logger) {
  const buffer = await downloadMediaMessage(media.source, 'buffer', {}, { logger })
  if (buffer.length > MAX_BYTES) throw new Error('Media exceeds the 48 MB limit.')
  return buffer
}

// Convert only the audio track of a media file supplied in the chat.
export async function extractUploadedAudio(buffer) {
  if (!ffmpeg) throw new Error('Audio converter is unavailable.')
  const dir = await mkdtemp(join(tmpdir(), 'lijaz-media-'))
  try {
    const input = join(dir, 'upload')
    await writeFile(input, buffer)
    return await new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', input, '-vn', '-codec:a', 'libmp3lame', '-q:a', '2', '-f', 'mp3', 'pipe:1'], { windowsHide: true })
    const chunks = []
    let size = 0
    let failure
    const timer = setTimeout(() => { failure = new Error('Audio conversion timed out.'); child.kill() }, 90000)
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BYTES) { failure = new Error('Audio exceeds the 48 MB limit.'); child.kill() }
      else chunks.push(chunk)
    })
    child.stderr.resume()
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', code => {
      clearTimeout(timer)
      if (failure || code !== 0 || !size) reject(failure || new Error('No audio track was found.'))
      else resolve(Buffer.concat(chunks))
    })
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
