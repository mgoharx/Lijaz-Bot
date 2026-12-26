import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import youtubeDl from 'youtube-dl-exec'
import ffmpegStatic from 'ffmpeg-static'
import { downloadFacebookViaRapidApi, getRapidApiConfig } from './rapidapi-media.js'

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const COOKIES_PATH = join(PROJECT_ROOT, 'cookies.txt')

const execute = promisify(execFile)
const maxBytes = 64 * 1024 * 1024
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const types = { mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime' }

export function facebookUrl(input) {
  try {
    const raw = String(input || '').trim()
    const match = raw.match(/https?:\/\/[^\s]+/i)
    const url = new URL(match ? match[0] : raw)
    const hosts = ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'mbasic.facebook.com', 'fb.com', 'www.fb.com', 'fb.watch']
    if (!['https:', 'http:'].includes(url.protocol) || !hosts.includes(url.hostname.toLowerCase())) return null
    if (url.username || url.password || url.port || url.pathname === '/') return null
    url.protocol = 'https:'
    return url.href
  } catch { return null }
}

function decodeHtmlUrl(raw) {
  if (!raw || typeof raw !== 'string') return null
  return raw
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003d/gi, '=')
    .replace(/\\u002f/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .trim()
}

function isValidFbPhotoUrl(url) {
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false
  const lower = url.toLowerCase()
  if (!lower.includes('fbcdn.net') && !lower.includes('facebook.com')) return false
  if (/(rsrc\.php|static\.xx\.fbcdn\.net|emoji|safe_image\.php|favicon|pixel|\/cp0\/|p32x32|p40x40|p50x50|s50x50|s60x60|s100x100|s130x130|p130x130|s160x160|p160x160|s200x200|_s\.jpg)/i.test(lower)) {
    return false
  }
  return true
}

async function fetchBufferWithType(url, { timeoutMs = 60000, max = maxBytes, headers = {} } = {}) {
  const res = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*', ...headers }
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const contentType = (res.headers.get('content-type') || '').toLowerCase()
  const declared = Number(res.headers.get('content-length') || 0)
  if (declared && declared > max) throw new Error(`File too large (${(declared / 1024 / 1024).toFixed(1)} MB)`)
  const buffer = Buffer.from(await res.arrayBuffer())
  if (!buffer.length) throw new Error(`Empty media response (HTTP ${res.status}, type=${contentType || 'none'}, len=${declared})`)
  if (buffer.length > max) throw new Error(`File too large (${(buffer.length / 1024 / 1024).toFixed(1)} MB)`)
  return { buffer, contentType }
}

async function fetchWithCurl(url, referer, userAgent = USER_AGENT) {
  const dir = await mkdtemp(join(tmpdir(), 'lijaz-curl-'))
  const outPath = join(dir, 'media.bin')
  try {
    const args = ['-sSL', '--http1.1', '--max-time', '30', '-A', userAgent, '-H', 'Accept: image/avif,image/webp,image/*,*/*', '-o', outPath, '-w', '%{http_code}|%{content_type}']
    if (referer) args.push('-e', referer)
    args.push(url)
    const { stdout } = await execute('curl.exe', args, { timeout: 35000, windowsHide: true })
    const [codeStr, ctype = ''] = String(stdout || '').trim().split('|')
    const code = Number(codeStr || 0)
    if (code < 200 || code >= 300) throw new Error(`curl HTTP ${code}`)
    const buffer = await readFile(outPath)
    if (!buffer.length) throw new Error(`curl empty (HTTP ${code}, type=${ctype || 'none'})`)
    return { buffer, contentType: ctype.toLowerCase() }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function ensurePlayableMp4(buffer, log = console.log) {
  if (!ffmpegStatic || !buffer?.length) return buffer
  const dir = await mkdtemp(join(tmpdir(), 'lijaz-fb-mp4-'))
  const inputPath = join(dir, 'in.mp4')
  const outputPath = join(dir, 'out.mp4')
  try {
    await writeFile(inputPath, buffer)
    // First try fast remux (keeps original HD quality & file size when already H.264)
    try {
      await execute(ffmpegStatic, [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-i', inputPath,
        '-c', 'copy',
        '-movflags', '+faststart',
        outputPath
      ], { timeout: 60000, maxBuffer: 512 * 1024, windowsHide: true })
      const remuxInfo = await stat(outputPath)
      if (remuxInfo.isFile() && remuxInfo.size > 0 && remuxInfo.size <= maxBytes && buffer.includes(Buffer.from('avc1'))) {
        log(`[FB] Fast remux (+faststart, already H.264): ${(buffer.length / 1024 / 1024).toFixed(2)} MB -> ${(remuxInfo.size / 1024 / 1024).toFixed(2)} MB`)
        return await readFile(outputPath)
      }
    } catch { /* fall through to re-encode */ }

    await execute(ffmpegStatic, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', inputPath,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
      '-movflags', '+faststart',
      '-fs', String(maxBytes),
      outputPath
    ], { timeout: 120000, maxBuffer: 512 * 1024, windowsHide: true })
    const info = await stat(outputPath)
    if (info.isFile() && info.size > 0 && info.size <= maxBytes) {
      log(`[FB] Video converted to WhatsApp H.264 MP4 (${(buffer.length / 1024 / 1024).toFixed(2)} MB -> ${(info.size / 1024 / 1024).toFixed(2)} MB)`)
      return await readFile(outputPath)
    }
    return buffer
  } catch (err) {
    log(`[FB] ⚠️ ffmpeg H.264 convert skipped: ${err?.message || err}`)
    return buffer
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// Download a playable Facebook video with audio when available (kept compatible with unit tests).
export async function downloadFacebookVideo(input, run = execute) {
  const url = facebookUrl(input)
  if (!url) throw new Error('Invalid Facebook link.')
  const dir = await mkdtemp(join(tmpdir(), 'lijaz-facebook-'))
  try {
    const args = [
      '--no-config', '--no-plugin-dirs', '--no-cache-dir', '--no-playlist',
      '--no-part', '--no-progress', '--no-warnings',
      '--user-agent', USER_AGENT,
      '--max-filesize', '64M', '--socket-timeout', '25', '--retries', '2',
      '--fragment-retries', '2',
      '--merge-output-format', 'mp4',
      '--format', 'bv*[ext=mp4]+ba[ext=m4a]/best[ext=mp4][acodec!=none]/best[acodec!=none]/best',
      '--output', join(dir, 'video.%(ext)s')
    ]
    if (ffmpegStatic) args.push('--ffmpeg-location', ffmpegStatic)
    if (existsSync(COOKIES_PATH)) args.push('--cookies', COOKIES_PATH)
    args.push('--', url)
    await run(youtubeDl.constants.YOUTUBE_DL_PATH, args, { timeout: 120000, maxBuffer: 1024 * 1024, windowsHide: true })
    const files = await readdir(dir)
    const name = files.find(file => /^video\.(mp4|webm|mkv|mov)$/.test(file))
    if (!name) throw new Error('No supported video file was produced.')
    const path = join(dir, name)
    const info = await stat(path)
    if (!info.isFile() || !info.size || info.size > maxBytes) throw new Error('Video is empty or exceeds 64 MB.')
    const extension = name.split('.').at(-1).toLowerCase()
    return { buffer: await readFile(path), extension, mimetype: types[extension] || 'video/mp4' }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function resolveRedirectUrl(targetUrl) {
  try {
    const res = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
      headers: { 'User-Agent': 'curl/8.4.0', Accept: '*/*' }
    })
    return res.url || targetUrl
  } catch {
    return targetUrl
  }
}

async function scrapeFacebookPage(targetUrl, log = console.log) {
  const resolved = await resolveRedirectUrl(targetUrl)
  if (resolved !== targetUrl) {
    log(`[FB] Resolved redirect -> ${resolved.slice(0, 120)}`)
  }
  const fbHost = ['https://www.', 'face', 'book.com'].join('')
  const fbidMatch = resolved.match(/[?&]fbid=(\d+)/i) || targetUrl.match(/[?&]fbid=(\d+)/i)
  const gdlHeaders = {
    'User-Agent': USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/png,image/svg+xml,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'same-origin'
  }
  const candidates = []
  if (fbidMatch) {
    candidates.push({ label: 'gallery-dl /photo/?fbid', url: `${fbHost}/photo/?fbid=${fbidMatch[1]}&set=`, headers: gdlHeaders })
  }
  candidates.push(
    { label: 'gallery-dl (resolved)', url: resolved, headers: gdlHeaders },
    { label: 'gallery-dl (original)', url: targetUrl, headers: gdlHeaders },
    { label: 'externalhit (resolved)', url: resolved, headers: { 'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)', Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } },
    { label: 'desktop-ua', url: resolved, headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } }
  )

  const videos = []
  const photos = []
  const seen = new Set()
  const addVideo = (u) => {
    const clean = decodeHtmlUrl(u)
    if (!clean || !/^https?:\/\//i.test(clean) || seen.has(clean)) return
    seen.add(clean)
    videos.push(clean)
  }
  const addPhoto = (u) => {
    const clean = decodeHtmlUrl(u)
    if (!isValidFbPhotoUrl(clean) || seen.has(clean)) return
    seen.add(clean)
    photos.push(clean)
  }

  for (const attempt of candidates) {
    try {
      log(`[FB] Fetching (${attempt.label})...`)
      const res = await fetch(attempt.url, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(25000),
        headers: attempt.headers
      })
      if (!res.ok) {
        log(`[FB] ⚠️ ${attempt.label} returned HTTP ${res.status}`)
        continue
      }
      if (res.url && res.url.includes('/login')) {
        log(`[FB] ⚠️ ${attempt.label} redirected to login page`)
        continue
      }
      const html = await res.text()
      if (!html || html.length < 300) {
        log(`[FB] ⚠️ ${attempt.label} returned short/empty HTML (${html?.length || 0} bytes)`)
        continue
      }
      if (html.includes('{"__dr":"CometErrorRoot.react"}')) {
        log(`[FB] ⚠️ ${attempt.label} hit Facebook rate-limit (CometErrorRoot)`)
        continue
      }

      // 1) Embedded HD/SD video URLs
      for (const key of ['browser_native_hd_url', 'playable_url_quality_hd', 'browser_native_sd_url', 'playable_url']) {
        const re = new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`, 'g')
        for (const m of html.matchAll(re)) addVideo(m[1])
      }

      // 2) gallery-dl exact full-resolution photo key FIRST: ,"image":{"uri":"..."
      for (const m of html.matchAll(/,"image"\s*:\s*\{\s*"uri"\s*:\s*"([^"]+)"/g)) addPhoto(m[1])
      for (const m of html.matchAll(/"photo_image"\s*:\s*\{[^}]*"uri"\s*:\s*"([^"]+)"/g)) addPhoto(m[1])
      for (const m of html.matchAll(/"viewer_image"\s*:\s*\{[^}]*"uri"\s*:\s*"([^"]+)"/g)) addPhoto(m[1])
      for (const m of html.matchAll(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/gi)) addPhoto(m[1])
      for (const m of html.matchAll(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/gi)) addPhoto(m[1])
      for (const m of html.matchAll(/<img[^>]+src=["'](https:\/\/scontent[^"']+)["']/gi)) addPhoto(m[1])
      for (const m of html.matchAll(/https:\\\/\\\/scontent[^"'\\s<>]+/g)) addPhoto(m[0])

      log(`[FB] ${attempt.label} HTTP 200 -> ${videos.length} video(s), ${photos.length} photo(s)`)
      // Keep going if only 1 og:image was found; stop early once we have videos or multiple real photos
      if (videos.length || photos.length >= 2) break
    } catch (err) {
      log(`[FB] ⚠️ ${attempt.label} error: ${err?.message || err}`)
    }
  }

  log(`[FB] HTML parsed total: ${videos.length} video(s), ${photos.length} photo(s)`)
  return { videos, photos }
}

// ---------- Facebook (HD Videos + Single/Multi Photos) ----------
export async function downloadFacebook(input, log = console.log) {
  const url = facebookUrl(input)
  if (!url) throw new Error('Invalid Facebook link.')

  const isPhotoHint = /\/(photo\.php|photos?\/)/i.test(url)
  log(`[FB] 5% Start: ${isPhotoHint ? 'Photo/Album' : 'Video/Post'} -> ${url}`)
  log(`[FB] 10% Cookies file: ${existsSync(COOKIES_PATH) ? 'FOUND' : 'NOT FOUND (public mode)'}`)

  const errors = []

  // Fast path: when RAPIDAPI_KEY is set, use RapidAPI directly (skips slow failing yt-dlp/HTML login loops on cloud hosts)
  if (getRapidApiConfig()) {
    try {
      const apiRes = await downloadFacebookViaRapidApi(url, log)
      if (apiRes) return apiRes
    } catch (err) {
      const msg = err?.message || 'unknown'
      errors.push(`rapidapi: ${msg}`)
      log(`[FB] ❌ RapidAPI failed: ${msg}`)
      log(`[FB] 0% ALL METHODS FAILED -> ${errors.join(' | ')}`)
      throw new Error('Facebook download failed.\n' + msg)
    }
  }

  // Resolve share/short links first so photo.php posts skip yt-dlp immediately
  const resolvedCheck = await resolveRedirectUrl(url)
  const isResolvedPhoto = /\/(photo\.php|photos?\/)/i.test(resolvedCheck)
  if (isResolvedPhoto && !isPhotoHint) {
    log('[FB] 15% Share link points to a Facebook photo (skipping yt-dlp video extractor)')
  }

  if (!isPhotoHint && !isResolvedPhoto) {
    const dir = await mkdtemp(join(tmpdir(), 'lijaz-facebook-hd-'))
    try {
      log('[FB] 20% Trying yt-dlp (HD H.264 + AAC)...')
      const args = [
        '--no-config', '--no-plugin-dirs', '--no-cache-dir', '--no-playlist',
        '--no-part', '--no-progress', '--no-warnings',
        '--user-agent', USER_AGENT,
        '--max-filesize', '64M', '--socket-timeout', '25', '--retries', '2',
        '--fragment-retries', '2',
        '--merge-output-format', 'mp4',
        '--format', 'bestvideo[vcodec^=avc1][height<=1080]+bestaudio[acodec^=mp4a]/bv*[ext=mp4][height<=1080]+ba[ext=m4a]/best[ext=mp4][acodec!=none]/best[acodec!=none]/best',
        '--output', join(dir, 'video.%(ext)s')
      ]
      if (ffmpegStatic) args.push('--ffmpeg-location', ffmpegStatic)
      if (existsSync(COOKIES_PATH)) args.push('--cookies', COOKIES_PATH)
      args.push('--', url)
      await execute(youtubeDl.constants.YOUTUBE_DL_PATH, args, { timeout: 120000, maxBuffer: 1024 * 1024, windowsHide: true })
      const files = await readdir(dir)
      const name = files.find(file => /^video\.(mp4|webm|mkv|mov)$/i.test(file))
      if (!name) throw new Error('No supported video file was produced.')
      const filePath = join(dir, name)
      const info = await stat(filePath)
      if (!info.isFile() || !info.size || info.size > maxBytes) throw new Error('Video is empty or exceeds 64 MB.')
      const rawBuf = await readFile(filePath)
      log(`[FB] 65% yt-dlp downloaded ${(rawBuf.length / 1024 / 1024).toFixed(2)} MB. Ensuring playable HD H.264...`)
      const buffer = await ensurePlayableMp4(rawBuf, log)
      log('[FB] 80% HD video ready to send!')
      return { items: [{ buffer, isVideo: true, mimetype: 'video/mp4' }], source: 'yt-dlp' }
    } catch (err) {
      const msg = err?.stderr?.trim()?.split('\n').at(-1) || err?.message || 'unknown'
      errors.push(`yt-dlp: ${msg}`)
      log(`[FB] ❌ yt-dlp failed: ${msg}`)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  try {
    log('[FB] 35% Trying direct Facebook HTML scraper (photos + HD video)...')
    const { videos, photos } = await scrapeFacebookPage(url, log)

    if (!isPhotoHint && videos.length) {
      try {
        log('[FB] 55% Downloading video from HTML metadata...')
        const { buffer: rawBuf } = await fetchBufferWithType(videos[0], { timeoutMs: 90000 })
        const buffer = await ensurePlayableMp4(rawBuf, log)
        log('[FB] 80% HTML video ready to send!')
        return { items: [{ buffer, isVideo: true, mimetype: 'video/mp4' }], source: 'fb-html' }
      } catch (err) {
        log(`[FB] ⚠️ HTML video download failed: ${err?.message || err}`)
      }
    }

    if (photos.length) {
      const targets = photos.slice(0, 12)
      log(`[FB] 45% Downloading ${targets.length} photo(s)...`)
      const fbReferer = ['https://www.', 'face', 'book.com/'].join('')
      const headerSets = [
        { label: 'externalhit', headers: { 'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)', Accept: 'image/*,*/*' } },
        { label: 'desktop+referer', headers: { 'User-Agent': USER_AGENT, Referer: fbReferer, Accept: 'image/avif,image/webp,image/*,*/*' } },
        { label: 'curl', headers: { 'User-Agent': 'curl/8.4.0', Accept: '*/*' } }
      ]
      const items = []
      for (let i = 0; i < targets.length; i++) {
        const pct = Math.round(45 + ((i + 1) / targets.length) * 35)
        log(`[FB] ${pct}% Photo ${i + 1}/${targets.length} URL: ${targets[i]}`)
        let downloaded = null
        let lastErr = null
        for (const hs of headerSets) {
          try {
            const res = await fetchBufferWithType(targets[i], { timeoutMs: 45000, headers: hs.headers })
            if (res.buffer.length >= 5000) {
              downloaded = res
              break
            }
            lastErr = new Error(`Tiny image (${res.buffer.length} bytes, ${res.contentType || 'unknown'})`)
          } catch (err) {
            lastErr = err
          }
        }
        if (!downloaded) {
          const curlAttempts = [
            { label: 'curl-externalhit', referer: null, ua: 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)' },
            { label: 'curl-desktop', referer: fbReferer, ua: USER_AGENT }
          ]
          for (const ca of curlAttempts) {
            try {
              const curlRes = await fetchWithCurl(targets[i], ca.referer, ca.ua)
              if (curlRes.buffer.length >= 5000) {
                downloaded = curlRes
                break
              }
              lastErr = new Error(`${ca.label} tiny image (${curlRes.buffer.length} bytes, ${curlRes.contentType || 'none'})`)
            } catch (err) {
              lastErr = err
            }
          }
        }
        if (downloaded) {
          const mimetype = downloaded.contentType.startsWith('image/') ? downloaded.contentType.split(';')[0] : 'image/jpeg'
          items.push({ buffer: downloaded.buffer, isVideo: false, mimetype })
          log(`[FB] ${pct}% Photo ${items.length} ready (${(downloaded.buffer.length / 1024).toFixed(0)} KB, ${mimetype})`)
        } else {
          let host = 'unknown'
          try { host = new URL(targets[i]).hostname } catch { /* ignore */ }
          log(`[FB] ❌ Photo ${i + 1}/${targets.length} (${host}) failed: ${lastErr?.message || lastErr}`)
        }
      }
      if (items.length) {
        log(`[FB] 80% fb-html ready: ${items.length} photo(s) downloaded!`)
        return { items, source: 'fb-html' }
      }
      if (isPhotoHint || isResolvedPhoto) {
        errors.push('Facebook CDN blocked this photo without login cookies (HTTP 204).')
      }
    }
    errors.push('fb-html: no downloadable media found')
  } catch (err) {
    const msg = err?.message || 'unknown'
    errors.push(`fb-html: ${msg}`)
    log(`[FB] ❌ fb-html failed: ${msg}`)
  }

  try {
    const apiRes = await downloadFacebookViaRapidApi(url, log)
    if (apiRes) return apiRes
  } catch (err) {
    const msg = err?.message || 'unknown'
    errors.push(`rapidapi: ${msg}`)
    log(`[FB] ❌ RapidAPI failed: ${msg}`)
  }

  log(`[FB] 0% ALL METHODS FAILED -> ${errors.join(' | ')}`)
  if (isPhotoHint || isResolvedPhoto) {
    throw new Error('Facebook photo could not be downloaded without login cookies (Meta CDN returned HTTP 204).\nTry a Facebook video/reel, or add cookies.txt.')
  }
  throw new Error('Facebook download failed.\n' + errors.slice(0, 2).join('\n'))
}
