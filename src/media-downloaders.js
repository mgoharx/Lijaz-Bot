import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import youtubeDl from 'youtube-dl-exec'
import ffmpegStatic from 'ffmpeg-static'
import { igdl } from 'ruhend-scraper'
import { downloadInstagramViaRapidApi, downloadYouTubeViaRapidApi, getRapidApiConfig } from './rapidapi-media.js'

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const COOKIES_PATH = join(PROJECT_ROOT, 'cookies.txt')

const execute = promisify(execFile)
const MAX_VIDEO_BYTES = 64 * 1024 * 1024
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

const VIDEO_TYPES = { mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime' }

export function tiktokUrl(input) {
  const match = String(input || '').match(/https?:\/\/(?:www\.|vm\.|vt\.|m\.)?tiktok\.com\/[^\s]+/i)
  return match ? match[0] : null
}

export function instagramUrl(input) {
  const match = String(input || '').match(/https?:\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/[^\s]+/i)
  return match ? match[0] : null
}

export function pinterestUrl(input) {
  const raw = String(input || '')
  let match = raw.match(/https?:\/\/[^\s]*pinterest[^\s]*\/pin\/[^\s]+/i)
  if (!match) match = raw.match(/https?:\/\/pin\.it\/[^\s]+/i)
  if (!match) {
    const bare = raw.match(/\bpin\.it\/[^\s]+/i)
    if (bare) return 'https://' + bare[0]
  }
  return match ? match[0] : null
}

async function fetchJson(url, timeoutMs = 25000, headers = {}) {
  const res = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json, text/plain, */*', ...headers }
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function fetchBuffer(url, { timeoutMs = 90000, maxBytes = MAX_VIDEO_BYTES, headers = {} } = {}) {
  const res = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*', ...headers }
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const declared = Number(res.headers.get('content-length') || 0)
  if (declared && declared > maxBytes) throw new Error(`File too large (${(declared / 1024 / 1024).toFixed(1)} MB)`)
  const buffer = Buffer.from(await res.arrayBuffer())
  if (!buffer.length) throw new Error('Empty media response')
  if (buffer.length > maxBytes) throw new Error(`File too large (${(buffer.length / 1024 / 1024).toFixed(1)} MB)`)
  return buffer
}

export async function downloadWithYtDlp(url, { format, maxBytes = MAX_VIDEO_BYTES, extraArgs = [], referer } = {}, run = execute) {
  const dir = await mkdtemp(join(tmpdir(), 'lijaz-ytdlp-'))
  try {
    const args = [
      '--no-config', '--no-plugin-dirs', '--no-cache-dir', '--no-playlist',
      '--no-part', '--no-progress', '--no-warnings',
      '--user-agent', USER_AGENT,
      '--max-filesize', `${Math.floor(maxBytes / (1024 * 1024))}M`,
      '--socket-timeout', '25', '--retries', '2', '--fragment-retries', '2',
      '--merge-output-format', 'mp4',
      '--format', format || 'bv*[ext=mp4]+ba[ext=m4a]/best[ext=mp4][acodec!=none]/best[acodec!=none]/best',
      '--output', join(dir, 'media.%(ext)s')
    ]
    if (referer) args.push('--referer', referer)
    if (ffmpegStatic) args.push('--ffmpeg-location', ffmpegStatic)
    if (existsSync(COOKIES_PATH)) args.push('--cookies', COOKIES_PATH)
    if (extraArgs.length) args.push(...extraArgs)
    args.push('--', url)
    await run(youtubeDl.constants.YOUTUBE_DL_PATH, args, { timeout: 120000, maxBuffer: 1024 * 1024, windowsHide: true })
    const files = await readdir(dir)
    const name = files.find(file => /^media\.(mp4|webm|mkv|mov|jpg|jpeg|png|webp)$/i.test(file))
    if (!name) throw new Error('No media file was produced.')
    const filePath = join(dir, name)
    const info = await stat(filePath)
    if (!info.isFile() || !info.size || info.size > maxBytes) throw new Error('Media is empty or exceeds the size limit.')
    const extension = name.split('.').at(-1).toLowerCase()
    const rawBuffer = await readFile(filePath)
    return { buffer: rawBuffer, extension, mimetype: VIDEO_TYPES[extension] || 'video/mp4' }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export function sanitizeFileName(value, fallback = 'media') {
  const cleaned = String(value || fallback).replace(/[^\w\s-]/g, '').trim().slice(0, 64)
  return cleaned || fallback
}

// ---------- TikTok (No-Watermark HD Videos & Photo Slideshows) ----------
export async function downloadTikTok(url, log = console.log) {
  const target = tiktokUrl(url)
  if (!target) throw new Error('Invalid TikTok link.')

  log(`[TT] 5% Start -> ${target}`)

  const downloadImages = async (imageUrls, title, source) => {
    const unique = [...new Set(imageUrls.filter(u => typeof u === 'string' && /^https?:\/\//i.test(u)))].slice(0, 20)
    if (!unique.length) throw new Error(`${source} returned 0 photo URLs`)
    log(`[TT] 25% Photo slideshow detected (${unique.length} photo(s)) via ${source}`)
    const items = []
    for (let i = 0; i < unique.length; i++) {
      const pct = Math.round(25 + ((i + 1) / unique.length) * 50)
      try {
        log(`[TT] ${pct}% Downloading photo ${i + 1}/${unique.length}...`)
        const { buffer, contentType } = await fetchBufferWithType(unique[i], {
          timeoutMs: 60000,
          headers: { Referer: 'https://www.tiktok.com/' }
        })
        const mimetype = contentType.startsWith('image/') ? contentType.split(';')[0] : 'image/jpeg'
        items.push({ url: unique[i], buffer, isVideo: false, mimetype })
        log(`[TT] ${pct}% Photo ${i + 1}/${unique.length} ready (${(buffer.length / 1024).toFixed(0)} KB, ${mimetype})`)
      } catch (err) {
        log(`[TT] ❌ Photo ${i + 1}/${unique.length} failed: ${err?.message || err}`)
      }
    }
    if (!items.length) throw new Error(`${source}: failed to download any photo`)
    return { items, title, source, isPhotoPost: true }
  }

  const errors = []

  // 1) TikWM API (supports both HD no-watermark videos AND photo slideshows)
  try {
    log('[TT] 15% Trying TikWM API...')
    const json = await fetchJson(`https://www.tikwm.com/api/?url=${encodeURIComponent(target)}&hd=1`)
    const d = json?.data || {}
    const title = d.title || 'TikTok Media'
    // Check images FIRST (photo posts often include background audio in `play`)
    if (Array.isArray(d.images) && d.images.length) {
      return await downloadImages(d.images, title, 'tikwm')
    }
    const videoUrl = d.hdplay || d.play
    if (!videoUrl) throw new Error('TikWM returned no video or photo URL')
    log('[TT] 45% Downloading video from TikWM...')
    const buffer = await fetchBuffer(videoUrl, { headers: { Referer: 'https://www.tiktok.com/' } }).catch(() => null)
    log(`[TT] 80% TikWM video ready${buffer ? ` (${(buffer.length / 1024 / 1024).toFixed(2)} MB)` : ' (URL stream)'}`)
    return {
      url: videoUrl,
      buffer,
      title,
      mimetype: 'video/mp4',
      source: 'tikwm',
      items: [{ url: videoUrl, buffer, isVideo: true, mimetype: 'video/mp4' }]
    }
  } catch (err) {
    const msg = err?.message || 'unknown'
    errors.push(`TikWM: ${msg}`)
    log(`[TT] ❌ TikWM failed: ${msg}`)
  }

  // 2) Siputzx backup API
  try {
    log('[TT] 35% Trying Siputzx backup API...')
    const json = await fetchJson(`https://api.siputzx.my.id/api/d/tiktok?url=${encodeURIComponent(target)}`)
    const d = json?.data || {}
    const title = d.title || d.metadata?.title || 'TikTok Media'
    const images = Array.isArray(d.images) ? d.images : Array.isArray(d.slides) ? d.slides : Array.isArray(d.photos) ? d.photos : null
    if (images && images.length) {
      return await downloadImages(images, title, 'siputzx')
    }
    const videoUrl = d.video_nowatermark || d.video || d.video_url || d.url || d.download_url || (Array.isArray(d.urls) ? d.urls[0] : null)
    if (!videoUrl) throw new Error('Siputzx returned no video or photo URL')
    log('[TT] 55% Downloading video from Siputzx...')
    const buffer = await fetchBuffer(videoUrl, { headers: { Referer: 'https://www.tiktok.com/' } }).catch(() => null)
    log(`[TT] 80% Siputzx video ready${buffer ? ` (${(buffer.length / 1024 / 1024).toFixed(2)} MB)` : ' (URL stream)'}`)
    return {
      url: videoUrl,
      buffer,
      title,
      mimetype: 'video/mp4',
      source: 'siputzx',
      items: [{ url: videoUrl, buffer, isVideo: true, mimetype: 'video/mp4' }]
    }
  } catch (err) {
    const msg = err?.message || 'unknown'
    errors.push(`Siputzx: ${msg}`)
    log(`[TT] ❌ Siputzx failed: ${msg}`)
  }

  // 3) Fallback: yt-dlp (videos)
  try {
    log('[TT] 65% Trying yt-dlp fallback...')
    const file = await downloadWithYtDlp(target)
    log(`[TT] 80% yt-dlp video ready (${(file.buffer.length / 1024 / 1024).toFixed(2)} MB)`)
    return {
      buffer: file.buffer,
      url: null,
      title: 'TikTok Video',
      mimetype: file.mimetype,
      source: 'yt-dlp',
      items: [{ buffer: file.buffer, isVideo: true, mimetype: file.mimetype || 'video/mp4' }]
    }
  } catch (err) {
    const msg = err?.stderr?.trim()?.split('\n').at(-1) || err?.message || 'unknown'
    errors.push(`yt-dlp: ${msg}`)
    log(`[TT] ❌ yt-dlp failed: ${msg}`)
  }

  log(`[TT] 0% ALL METHODS FAILED -> ${errors.join(' | ')}`)
  throw new Error('TikTok download failed.\n' + errors.slice(0, 2).join('\n'))
}

async function ensurePlayableMp4(buffer, log = console.log) {
  if (!ffmpegStatic || !buffer?.length) return buffer
  const dir = await mkdtemp(join(tmpdir(), 'lijaz-mp4-'))
  const inputPath = join(dir, 'in.mp4')
  const outputPath = join(dir, 'out.mp4')
  try {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(inputPath, buffer)
    await execute(ffmpegStatic, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', inputPath,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
      '-movflags', '+faststart',
      '-fs', String(MAX_VIDEO_BYTES),
      outputPath
    ], { timeout: 120000, maxBuffer: 512 * 1024, windowsHide: true })
    const info = await stat(outputPath)
    if (info.isFile() && info.size > 0 && info.size <= MAX_VIDEO_BYTES) {
      log(`[IG] Video converted to WhatsApp H.264 MP4 (${(buffer.length / 1024 / 1024).toFixed(2)} MB -> ${(info.size / 1024 / 1024).toFixed(2)} MB)`)
      return await readFile(outputPath)
    }
    return buffer
  } catch (err) {
    log('[IG] ⚠️ ffmpeg H.264 convert skipped:', err?.message || err)
    return buffer
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function fetchBufferWithType(url, { timeoutMs = 90000, maxBytes = MAX_VIDEO_BYTES, headers = {} } = {}) {
  const res = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*', ...headers }
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const contentType = (res.headers.get('content-type') || '').toLowerCase()
  const declared = Number(res.headers.get('content-length') || 0)
  if (declared && declared > maxBytes) throw new Error(`File too large (${(declared / 1024 / 1024).toFixed(1)} MB)`)
  const buffer = Buffer.from(await res.arrayBuffer())
  if (!buffer.length) throw new Error('Empty media response')
  if (buffer.length > maxBytes) throw new Error(`File too large (${(buffer.length / 1024 / 1024).toFixed(1)} MB)`)
  return { buffer, contentType }
}

function sniffIsVideo(buffer, contentType, mediaUrl, targetUrl) {
  if (contentType.startsWith('video/')) return true
  if (contentType.startsWith('image/')) return false
  if (buffer?.length >= 12) {
    // MP4 / MOV ftyp box
    if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') return true
    // JPEG / PNG / WEBP magic bytes
    if (buffer[0] === 0xff && buffer[1] === 0xd8) return false
    if (buffer[0] === 0x89 && buffer.subarray(1, 4).toString('ascii') === 'PNG') return false
    if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return false
  }
  return /\.(mp4|mov|avi|mkv|webm)(\?|$)/i.test(mediaUrl || '') ||
    targetUrl.includes('/reel/') ||
    targetUrl.includes('/reels/') ||
    targetUrl.includes('/tv/')
}

function decodeEscapedUrl(raw) {
  if (!raw || typeof raw !== 'string') return null
  return raw
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003d/gi, '=')
    .replace(/\\u002f/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/\\"/g, '"')
    .trim()
}

function extractInstagramShortcode(url) {
  const m = String(url || '').match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i)
  return m ? m[1] : null
}

function pickBestThumbnail(thumbnails) {
  if (!Array.isArray(thumbnails) || !thumbnails.length) return null
  const scored = thumbnails
    .filter(t => t && typeof t.url === 'string' && /^https?:\/\//i.test(t.url))
    .map(t => ({ url: t.url, score: (Number(t.width) || 0) * (Number(t.height) || 0) }))
  if (!scored.length) return null
  scored.sort((a, b) => b.score - a.score)
  return scored[0].url
}

async function scrapeInstagramEmbed(target, log = console.log) {
  const shortcode = extractInstagramShortcode(target)
  if (!shortcode) throw new Error('Could not extract Instagram shortcode')
  const embedHost = ['https://www.', 'insta', 'gram.com'].join('')
  const embedUrl = `${embedHost}/p/${shortcode}/embed/captioned/`
  log(`[IG] Fetching embed page for shortcode: ${shortcode}`)
  const res = await fetch(embedUrl, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9'
    }
  })
  if (!res.ok) throw new Error(`Embed HTTP ${res.status}`)
  const html = await res.text()
  if (!html || html.length < 500) throw new Error('Embed page returned empty HTML')

  const mediaList = []
  const seen = new Set()
  const push = (url, type) => {
    const clean = decodeEscapedUrl(url)
    if (!clean || !/^https?:\/\//i.test(clean)) return
    if (/static\.cdninstagram\.com|rsrc\.php|150x150|s150x150|profile_pic/i.test(clean)) return
    if (seen.has(clean)) return
    seen.add(clean)
    mediaList.push({ url: clean, type })
  }

  // 1) Parse contextJSON (contains full sidecar/carousel items)
  const ctxMatch = html.match(/"contextJSON":"((?:[^"\\]|\\.)*)"/)
  if (ctxMatch) {
    try {
      const ctx = JSON.parse(JSON.parse(`"${ctxMatch[1]}"`))
      const media = ctx?.gql_data?.shortcode_media
      const children = media?.edge_sidecar_to_children?.edges
      if (Array.isArray(children) && children.length) {
        for (const edge of children) {
          const node = edge?.node
          if (!node) continue
          if (node.is_video && node.video_url) push(node.video_url, 'video')
          else if (node.display_url) push(node.display_url, 'image')
        }
      } else if (media) {
        if (media.is_video && media.video_url) push(media.video_url, 'video')
        else if (media.display_url) push(media.display_url, 'image')
      }
    } catch { /* fall through to regex */ }
  }

  // 2) Fallback: video_url / display_url / EmbeddedMediaImage in HTML
  if (!mediaList.length) {
    for (const m of html.matchAll(/"video_url"\s*:\s*"([^"]+)"/g)) {
      push(m[1], 'video')
    }
    for (const m of html.matchAll(/"display_url"\s*:\s*"([^"]+)"/g)) {
      push(m[1], 'image')
    }
    for (const m of html.matchAll(/<img[^>]+class="[^"]*EmbeddedMediaImage[^"]*"[^>]+src="([^"]+)"/gi)) {
      push(m[1], 'image')
    }
  }

  const videos = mediaList.filter(m => m.type === 'video').length
  const photos = mediaList.filter(m => m.type === 'image').length
  log(`[IG] Embed page parsed: ${mediaList.length} item(s) (${videos} video, ${photos} photo)`)
  return mediaList
}

async function extractInstagramWithYtDlp(target, log = console.log) {
  const args = [
    '--no-config', '--no-plugin-dirs', '--no-cache-dir', '--yes-playlist',
    '--no-warnings', '--skip-download', '--dump-single-json',
    '--ignore-no-formats-error',
    '--user-agent', USER_AGENT,
    '--socket-timeout', '25', '--retries', '2'
  ]
  if (existsSync(COOKIES_PATH)) args.push('--cookies', COOKIES_PATH)
  args.push('--', target)
  const { stdout } = await execute(youtubeDl.constants.YOUTUBE_DL_PATH, args, {
    timeout: 90000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true
  })
  const info = JSON.parse(stdout)
  const entries = Array.isArray(info?.entries) && info.entries.length ? info.entries.filter(Boolean) : [info]
  const mediaList = []
  for (const entry of entries) {
    const formats = Array.isArray(entry?.formats) ? entry.formats.filter(f => f && f.url && f.vcodec !== 'none') : []
    if (formats.length) {
      const best = formats
        .slice()
        .sort((a, b) => ((b.ext === 'mp4' ? 1 : 0) - (a.ext === 'mp4' ? 1 : 0)) || ((b.height || 0) - (a.height || 0)))[0]
      mediaList.push({ url: best.url, type: 'video' })
    } else if (entry?.url && /\.(mp4|mov|webm)(\?|$)/i.test(entry.url)) {
      mediaList.push({ url: entry.url, type: 'video' })
    } else {
      const imgUrl = pickBestThumbnail(entry?.thumbnails) || (entry?.thumbnail && /^https?:\/\//i.test(entry.thumbnail) ? entry.thumbnail : null)
      if (imgUrl) mediaList.push({ url: imgUrl, type: 'image' })
    }
  }
  const videos = mediaList.filter(m => m.type === 'video').length
  const photos = mediaList.filter(m => m.type === 'image').length
  log(`[IG] yt-dlp metadata parsed: ${mediaList.length} item(s) (${videos} video, ${photos} photo)`)
  return mediaList
}

// ---------- Instagram (Reels / Posts / Multi-Photo Carousels) ----------
export async function downloadInstagram(url, log = console.log) {
  const target = instagramUrl(url)
  if (!target) throw new Error('Invalid Instagram link.')

  const isReel = /\/(reel|reels|tv)\//i.test(target)
  log(`[IG] 5% Start: ${isReel ? 'Reel/Video' : 'Post/Carousel'} -> ${target}`)
  log(`[IG] 10% Cookies file: ${existsSync(COOKIES_PATH) ? 'FOUND' : 'NOT FOUND (public mode)'}`)

  const collectUnique = async (list, sourceName) => {
    const seen = new Set()
    const rawItems = []
    for (const item of list || []) {
      const mediaUrl = typeof item === 'string' ? item : item?.url
      if (!mediaUrl || typeof mediaUrl !== 'string') continue
      if (seen.has(mediaUrl)) continue
      seen.add(mediaUrl)
      rawItems.push({ url: mediaUrl, hintType: item?.type || null })
      if (rawItems.length >= 12) break
    }
    if (!rawItems.length) throw new Error(`${sourceName} returned 0 media items`)
    log(`[IG] 30% ${sourceName} found ${rawItems.length} item(s). Downloading...`)

    const out = []
    for (let i = 0; i < rawItems.length; i++) {
      const entry = rawItems[i]
      const pct = Math.round(30 + ((i + 1) / rawItems.length) * 40)
      try {
        log(`[IG] ${pct}% Downloading item ${i + 1}/${rawItems.length}...`)
        const { buffer: rawBuf, contentType } = await fetchBufferWithType(entry.url, { timeoutMs: 90000 })
        const isVideo = entry.hintType === 'video' ? true : entry.hintType === 'image' ? false : sniffIsVideo(rawBuf, contentType, entry.url, target)
        let finalBuf = rawBuf
        if (isVideo) {
          log(`[IG] ${pct}% Item ${i + 1}/${rawItems.length} is VIDEO (${(rawBuf.length / 1024 / 1024).toFixed(2)} MB, ${contentType || 'unknown'}). Ensuring playable H.264...`)
          finalBuf = await ensurePlayableMp4(rawBuf, log)
        } else {
          log(`[IG] ${pct}% Item ${i + 1}/${rawItems.length} is PHOTO (${(rawBuf.length / 1024).toFixed(0)} KB, ${contentType || 'unknown'})`)
        }
        out.push({ url: entry.url, buffer: finalBuf, isVideo, mimetype: isVideo ? 'video/mp4' : (contentType.startsWith('image/') ? contentType.split(';')[0] : 'image/jpeg') })
      } catch (itemErr) {
        log(`[IG] ❌ Item ${i + 1}/${rawItems.length} failed: ${itemErr?.message || itemErr}`)
      }
    }
    return out
  }

  const errors = []

  // Fast path: when RAPIDAPI_KEY is set, use RapidAPI directly (avoids Instagram 429 rate-limits on cloud hosts)
  if (getRapidApiConfig()) {
    try {
      const apiRes = await downloadInstagramViaRapidApi(target, log)
      if (apiRes) return apiRes
    } catch (err) {
      const msg = err?.message || 'unknown'
      errors.push(`rapidapi: ${msg}`)
      log(`[IG] ❌ RapidAPI failed: ${msg}`)
      log(`[IG] 0% ALL METHODS FAILED -> ${errors.join(' | ')}`)
      throw new Error('Instagram download failed.\n' + msg)
    }
  }

  // 1) For Reels/Videos: try yt-dlp direct download first (best audio+video merge)
  if (isReel) {
    try {
      log('[IG] 20% Trying yt-dlp for reel/video...')
      const file = await downloadWithYtDlp(target, {
        format: 'bestvideo[vcodec^=avc1]+bestaudio[acodec^=mp4a]/best[ext=mp4][acodec!=none]/best[ext=mp4]/best'
      })
      log(`[IG] 65% yt-dlp downloaded ${(file.buffer.length / 1024 / 1024).toFixed(2)} MB. Ensuring playable H.264...`)
      const buffer = await ensurePlayableMp4(file.buffer, log)
      log('[IG] 80% Reel ready to send!')
      return { items: [{ buffer, isVideo: true, mimetype: 'video/mp4' }], source: 'yt-dlp' }
    } catch (err) {
      const msg = err?.stderr?.trim()?.split('\n').at(-1) || err?.message || 'unknown'
      errors.push(`yt-dlp: ${msg}`)
      log(`[IG] ❌ yt-dlp failed: ${msg}`)
    }
  }

  // 2) Direct Instagram embed scraper (handles single photos, videos & multi-photo carousels)
  try {
    log('[IG] 25% Trying direct Instagram embed scraper...')
    const embedMedia = await scrapeInstagramEmbed(target, log)
    const items = await collectUnique(embedMedia, 'ig-embed')
    if (items.length) {
      log(`[IG] 80% ig-embed ready: ${items.length} item(s) downloaded!`)
      return { items, source: 'ig-embed' }
    }
    errors.push('ig-embed: downloaded 0 items')
  } catch (err) {
    const msg = err?.message || 'unknown'
    errors.push(`ig-embed: ${msg}`)
    log(`[IG] ❌ ig-embed failed: ${msg}`)
  }

  // 3) yt-dlp JSON metadata extractor (supports photo/carousel posts via --ignore-no-formats-error)
  try {
    log('[IG] 45% Trying yt-dlp metadata extractor (photos + carousels)...')
    const ytMedia = await extractInstagramWithYtDlp(target, log)
    const items = await collectUnique(ytMedia, 'yt-dlp-meta')
    if (items.length) {
      log(`[IG] 80% yt-dlp-meta ready: ${items.length} item(s) downloaded!`)
      return { items, source: 'yt-dlp-meta' }
    }
    errors.push('yt-dlp-meta: downloaded 0 items')
  } catch (err) {
    const msg = err?.stderr?.trim()?.split('\n').at(-1) || err?.message || 'unknown'
    errors.push(`yt-dlp-meta: ${msg}`)
    log(`[IG] ❌ yt-dlp-meta failed: ${msg}`)
  }

  // 4) Backup: Siputzx API
  try {
    log('[IG] 60% Trying Siputzx backup API...')
    const json = await fetchJson(`https://api.siputzx.my.id/api/d/igdl?url=${encodeURIComponent(target)}`)
    const list = Array.isArray(json?.data) ? json.data : json?.data?.media || []
    const items = await collectUnique(list, 'Siputzx')
    if (items.length) {
      log(`[IG] 80% Siputzx ready: ${items.length} item(s) downloaded!`)
      return { items, source: 'siputzx' }
    }
    errors.push('Siputzx: downloaded 0 items')
  } catch (err) {
    const msg = err?.message || 'unknown'
    errors.push(`Siputzx: ${msg}`)
    log(`[IG] ❌ Siputzx failed: ${msg}`)
  }

  // 5) Last resort: ruhend-scraper (in case its API comes back online)
  try {
    log('[IG] 70% Trying ruhend-scraper (last resort)...')
    const data = await igdl(target)
    const items = await collectUnique(data?.data, 'ruhend-scraper')
    if (items.length) {
      log(`[IG] 80% ruhend-scraper ready: ${items.length} item(s) downloaded!`)
      return { items, source: 'ruhend-scraper' }
    }
    errors.push('ruhend-scraper: downloaded 0 items')
  } catch (err) {
    const msg = err?.message || 'unknown'
    errors.push(`ruhend-scraper: ${msg}`)
    log(`[IG] ❌ ruhend-scraper failed: ${msg}`)
  }

  log(`[IG] 0% ALL METHODS FAILED -> ${errors.join(' | ')}`)
  throw new Error('Instagram download failed.\n' + errors.slice(0, 3).join('\n'))
}

function isValidPinMedia(url) {
  if (!url || typeof url !== 'string') return false
  const lower = url.toLowerCase()
  if (lower.includes('s.pinimg.com') || lower.includes('/webapp/') || lower.includes('favicon') || lower.includes('default_')) return false
  if (/\/(30x30|40x40|75x75|140x140|170x|200x150)_/i.test(lower)) return false
  return lower.includes('pinimg.com') || lower.startsWith('http')
}

function findPinObjectById(node, pinId, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 14) return null
  if (String(node.id || '') === pinId && (node.images || node.videos)) return node
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findPinObjectById(item, pinId, depth + 1)
      if (found) return found
    }
    return null
  }
  if (node[pinId] && typeof node[pinId] === 'object' && (node[pinId].images || node[pinId].videos)) {
    return node[pinId]
  }
  for (const key of Object.keys(node)) {
    const found = findPinObjectById(node[key], pinId, depth + 1)
    if (found) return found
  }
  return null
}

function getMetaContent(html, property) {
  const esc = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m1 = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${esc}["'][^>]+content=["']([^"']+)["']`, 'i'))
  if (m1?.[1]) return m1[1]
  const m2 = html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${esc}["']`, 'i'))
  return m2?.[1] || null
}

function decodeHtml(str) {
  return String(str || '').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim()
}

function extractPinVideoList(pinObj) {
  const lists = []
  if (pinObj?.videos?.video_list && typeof pinObj.videos.video_list === 'object') {
    lists.push(pinObj.videos.video_list)
  }
  // Pinterest Idea / Story video pins
  const pages = pinObj?.story_pin_data?.pages
  if (Array.isArray(pages)) {
    for (const page of pages) {
      for (const block of page?.blocks || []) {
        const vl = block?.video?.video_list
        if (vl && typeof vl === 'object') lists.push(vl)
      }
    }
  }
  const mp4s = []
  let hasHls = false
  for (const videoList of lists) {
    for (const v of Object.values(videoList)) {
      if (!v?.url || typeof v.url !== 'string') continue
      if (/\.mp4(\?|$)/i.test(v.url)) {
        mp4s.push(v)
      } else if (/\.m3u8(\?|$)/i.test(v.url)) {
        hasHls = true
      }
    }
  }
  mp4s.sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)))
  return { bestMp4: mp4s[0]?.url || null, hasHls, hasVideoObject: lists.length > 0 || Boolean(pinObj?.is_video) }
}

// ---------- Pinterest (Exact Pin Parser + Video-First + yt-dlp fallback) ----------
async function scrapePinterestDirect(targetUrl, log = console.log) {
  const res = await fetch(targetUrl, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9'
    }
  })
  if (!res.ok) throw new Error(`Pinterest HTTP ${res.status}`)
  const finalUrl = res.url || targetUrl
  const html = await res.text()
  const pinId = finalUrl.match(/\/pin\/(\d+)/)?.[1] || targetUrl.match(/\/pin\/(\d+)/)?.[1] || null
  let title = decodeHtml(getMetaContent(html, 'og:title')) || 'Pinterest Pin'

  let bestImageUrl = null
  let bestMp4Url = null
  let hasVideoHint = false

  // 1) Collect from JSON-LD (do NOT return an image before checking all video sources!)
  const ldMatches = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)
  for (const m of ldMatches) {
    try {
      const data = JSON.parse(m[1])
      const entries = Array.isArray(data) ? data : [data]
      for (const entry of entries) {
        if (entry?.['@type'] === 'VideoObject') {
          hasVideoHint = true
          if (entry?.contentUrl) {
            const cUrl = String(entry.contentUrl).replace(/\\u002F/gi, '/')
            if (/\.mp4(\?|$)/i.test(cUrl) && !bestMp4Url) {
              bestMp4Url = cUrl
              title = decodeHtml(entry.name || title)
            }
          }
        }
        const imgField = Array.isArray(entry?.image) ? entry.image[0] : (entry?.image?.url || entry?.image)
        if (!bestImageUrl && typeof imgField === 'string' && isValidPinMedia(imgField)) {
          bestImageUrl = imgField.replace(/\\u002F/gi, '/')
          title = decodeHtml(entry.headline || entry.name || title)
        }
      }
    } catch { /* skip malformed json-ld */ }
  }

  // 2) Exact pin object inside __PWS_DATA__ / __PWS_INITIAL_PROPS__ keyed by pinId
  if (pinId) {
    const scriptMatches = html.matchAll(/<script[^>]+(?:id=["']__PWS_(?:DATA|INITIAL_PROPS)__["'][^>]*|type=["']application\/json["'][^>]*)>([\s\S]*?)<\/script>/gi)
    for (const m of scriptMatches) {
      if (!m[1].includes(pinId)) continue
      try {
        const json = JSON.parse(m[1])
        const pinObj = findPinObjectById(json, pinId)
        if (!pinObj) continue

        title = decodeHtml(pinObj.title || pinObj.grid_title || title)
        const { bestMp4, hasHls, hasVideoObject } = extractPinVideoList(pinObj)
        if (hasVideoObject || hasHls) hasVideoHint = true
        if (bestMp4 && !bestMp4Url) bestMp4Url = bestMp4

        const origUrl = pinObj?.images?.orig?.url || pinObj?.images?.['736x']?.url || pinObj?.images?.['564x']?.url
        if (origUrl && isValidPinMedia(origUrl)) {
          bestImageUrl = origUrl
        }
        if (bestMp4Url) break
      } catch { /* skip malformed json */ }
    }
  }

  // 3) Check og:video meta tags (NEVER blind regex over related pins)
  const ogVideo = decodeHtml(getMetaContent(html, 'og:video:secure_url') || getMetaContent(html, 'og:video'))
  if (ogVideo && isValidPinMedia(ogVideo)) {
    hasVideoHint = true
    if (!bestMp4Url && /\.mp4(\?|$)/i.test(ogVideo)) {
      bestMp4Url = ogVideo
    }
  }

  // Priority A: Direct MP4 video found for this exact pin
  if (bestMp4Url) {
    log(`[PIN] Video MP4 found for pin ${pinId || 'unknown'}. Downloading...`)
    const buffer = await fetchBuffer(bestMp4Url, { timeoutMs: 90000 })
    return { isVideo: true, url: bestMp4Url, buffer, title, author: null }
  }

  // Priority B: Video pin detected (HLS .m3u8 / VideoObject) — signal caller to use yt-dlp instead of returning cover photo!
  if (hasVideoHint) {
    log(`[PIN] Video pin detected (no direct MP4, likely HLS .m3u8). Switching to yt-dlp...`)
    return { isVideoHintOnly: true, fallbackImageUrl: bestImageUrl, title, author: null }
  }

  // Priority C: Real photo pin
  if (!bestImageUrl) {
    const ogImg = decodeHtml(getMetaContent(html, 'og:image'))
    if (ogImg && isValidPinMedia(ogImg)) {
      bestImageUrl = ogImg
    }
  }
  if (bestImageUrl) {
    const upgraded = bestImageUrl.replace(/\/(?:236x|474x|564x|736x)\//i, '/originals/')
    if (upgraded !== bestImageUrl) {
      const origBuf = await fetchBuffer(upgraded, { timeoutMs: 60000 }).catch(() => null)
      if (origBuf) return { isVideo: false, url: upgraded, buffer: origBuf, title, author: null }
    }
    const buffer = await fetchBuffer(bestImageUrl, { timeoutMs: 60000 })
    return { isVideo: false, url: bestImageUrl, buffer, title, author: null }
  }

  throw new Error('No exact media found for this Pinterest pin.')
}

export async function downloadPinterest(url, log = console.log) {
  const target = pinterestUrl(url)
  if (!target) throw new Error('Invalid Pinterest link.')

  log(`[PIN] 5% Start -> ${target}`)
  let fallbackImageUrl = null
  let fallbackTitle = 'Pinterest Pin'

  // 1) Direct Pinterest exact pin scraper
  try {
    const direct = await scrapePinterestDirect(target, log)
    if (direct && !direct.isVideoHintOnly) {
      if (direct.isVideo && direct.buffer) {
        log(`[PIN] 70% Ensuring WhatsApp-playable H.264 MP4...`)
        direct.buffer = await ensurePlayableMp4(direct.buffer, log)
      }
      log(`[PIN] 90% Ready (${direct.isVideo ? 'VIDEO' : 'PHOTO'}) via direct parser`)
      return direct
    }
    if (direct?.isVideoHintOnly) {
      fallbackImageUrl = direct.fallbackImageUrl || null
      fallbackTitle = direct.title || fallbackTitle
    }
  } catch (err) {
    log(`[PIN] ⚠️ Direct parser failed: ${err?.message || err}`)
  }

  // 2) yt-dlp (downloads Pinterest HLS .m3u8 & MP4 video pins with audio!)
  try {
    log('[PIN] 40% Trying yt-dlp for video pin...')
    const file = await downloadWithYtDlp(target, {
      format: 'bestvideo[vcodec^=avc1]+bestaudio[acodec^=mp4a]/best[ext=mp4][acodec!=none]/best[ext=mp4]/best'
    })
    log(`[PIN] 70% yt-dlp downloaded ${(file.buffer.length / 1024 / 1024).toFixed(2)} MB. Ensuring playable H.264...`)
    const buffer = await ensurePlayableMp4(file.buffer, log)
    log('[PIN] 90% Ready (VIDEO) via yt-dlp')
    return { isVideo: true, url: null, buffer, title: fallbackTitle || 'Pinterest Video', author: null }
  } catch (err) {
    const msg = err?.stderr?.trim()?.split('\n').at(-1) || err?.message || 'unknown'
    log(`[PIN] ⚠️ yt-dlp failed: ${msg}`)
  }

  // 3) Backup API (Nexray)
  try {
    log('[PIN] 60% Trying Nexray backup API...')
    const json = await fetchJson(`https://api.nexray.web.id/downloader/pinterest?url=${encodeURIComponent(target)}`, 30000)
    const pin = json?.result
    if (json?.status && pin) {
      const isVideo = Boolean(pin.video)
      const mediaUrl = pin.video || pin.image || pin.url
      if (mediaUrl) {
        let buffer = await fetchBuffer(mediaUrl, { timeoutMs: 120000, headers: { Referer: 'https://www.pinterest.com/' } }).catch(() => null)
        if (isVideo && buffer) buffer = await ensurePlayableMp4(buffer, log)
        return {
          isVideo,
          url: mediaUrl,
          buffer,
          title: pin.title || fallbackTitle || 'Pinterest Pin',
          author: pin.author && pin.author !== 'Unknown' ? pin.author : null
        }
      }
    }
  } catch (err) {
    log(`[PIN] ⚠️ Nexray failed: ${err?.message || err}`)
  }

  // 4) Absolute last resort: if video download failed everywhere, send the cover photo rather than failing completely
  if (fallbackImageUrl) {
    log('[PIN] ⚠️ Video methods failed; falling back to pin cover image')
    const buffer = await fetchBuffer(fallbackImageUrl, { timeoutMs: 60000 })
    return { isVideo: false, url: fallbackImageUrl, buffer, title: fallbackTitle, author: null }
  }

  throw new Error('Pinterest media could not be downloaded.')
}

// ---------- YouTube (Links & Search via yt-dlp + Node JS runtime) ----------
export function youtubeUrl(input) {
  const match = String(input || '').match(/https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?[^\s]+|shorts\/[^\s]+|live\/[^\s]+|embed\/[^\s]+)|youtu\.be\/[^\s]+)/i)
  return match ? match[0] : null
}

async function getYouTubeTitle(target) {
  const args = ['--no-config', '--no-warnings', '--no-playlist', '--js-runtimes', 'node', '--print', '%(title)s']
  if (existsSync(COOKIES_PATH)) args.push('--cookies', COOKIES_PATH)
  args.push('--', target)
  const { stdout } = await execute(youtubeDl.constants.YOUTUBE_DL_PATH, args, { timeout: 25000, maxBuffer: 512 * 1024, windowsHide: true })
  return String(stdout || '').trim().split('\n')[0] || 'YouTube Video'
}

export async function downloadYouTube(input, log = console.log) {
  const raw = String(input || '').trim()
  if (!raw) throw new Error('Invalid YouTube link or search query.')

  const directUrl = youtubeUrl(raw)
  const target = directUrl || `ytsearch1:${raw}`
  log(`[YT] 5% Start: ${directUrl ? 'Link' : 'Search'} -> ${target}`)
  log(`[YT] 10% Cookies file: ${existsSync(COOKIES_PATH) ? 'FOUND' : 'NOT FOUND (public mode)'}`)

  const errors = []

  // Fast path: when RAPIDAPI_KEY is set, use RapidAPI directly (skips slow failing yt-dlp loops on cloud hosts)
  if (directUrl && getRapidApiConfig()) {
    try {
      const apiRes = await downloadYouTubeViaRapidApi(directUrl, log)
      if (apiRes) return apiRes
    } catch (err) {
      const msg = err?.message || 'unknown'
      errors.push(`rapidapi: ${msg}`)
      log(`[YT] ❌ RapidAPI failed: ${msg}`)
      log(`[YT] 0% ALL METHODS FAILED -> ${errors.join(' | ')}`)
      throw new Error('YouTube download failed.\n' + msg)
    }
  }

  const strategies = [
    { label: 'default+node', extraArgs: ['--js-runtimes', 'node'] },
    { label: 'tv+android_vr', extraArgs: ['--js-runtimes', 'node', '--extractor-args', 'youtube:player_client=tv,android_vr'] },
    { label: 'mweb+ios', extraArgs: ['--js-runtimes', 'node', '--extractor-args', 'youtube:player_client=mweb,ios'] }
  ]

  const format = 'bestvideo[vcodec^=avc1][height<=720]+bestaudio[acodec^=mp4a]/best[ext=mp4][acodec!=none]/best[ext=mp4]/best'

  for (let i = 0; i < strategies.length; i++) {
    const s = strategies[i]
    const pct = 20 + i * 20
    try {
      log(`[YT] ${pct}% Trying yt-dlp (${s.label})...`)
      const file = await downloadWithYtDlp(target, { format, extraArgs: s.extraArgs })
      log(`[YT] 75% Downloaded ${(file.buffer.length / 1024 / 1024).toFixed(2)} MB via ${s.label}. Fetching title...`)
      const title = await getYouTubeTitle(target).catch(() => (directUrl ? 'YouTube Video' : raw))
      log(`[YT] 90% Ready: ${title}`)
      return { buffer: file.buffer, title, mimetype: file.mimetype || 'video/mp4', extension: file.extension || 'mp4', source: `yt-dlp:${s.label}` }
    } catch (err) {
      const msg = err?.stderr?.trim()?.split('\n').at(-1) || err?.message || 'unknown'
      errors.push(`${s.label}: ${msg}`)
      log(`[YT] ❌ ${s.label} failed: ${msg}`)
    }
  }

  log(`[YT] 0% ALL METHODS FAILED -> ${errors.join(' | ')}`)
  throw new Error('YouTube download failed.\n' + errors.slice(0, 2).join('\n'))
}
