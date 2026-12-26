const MAX_BYTES = 64 * 1024 * 1024
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

export function getRapidApiConfig(env = process.env) {
  const key = String(env.RAPIDAPI_KEY || '').trim()
  const host = String(env.RAPIDAPI_HOST || 'social-media-video-downloader.p.rapidapi.com').trim()
  return key && host ? { key, host } : null
}

export function extractYouTubeVideoId(input) {
  const raw = String(input || '').trim()
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw
  try {
    const match = raw.match(/https?:\/\/[^\s]+/i)
    const url = new URL(match ? match[0] : raw)
    const host = url.hostname.toLowerCase()
    if (host === 'youtu.be') {
      const id = url.pathname.replace(/^\/+/, '').split('/')[0]
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null
    }
    if (host.includes('youtube.com')) {
      const v = url.searchParams.get('v')
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v
      const parts = url.pathname.split('/').filter(Boolean)
      const idx = parts.findIndex(p => ['shorts', 'live', 'embed', 'v'].includes(p))
      if (idx !== -1 && /^[A-Za-z0-9_-]{11}$/.test(parts[idx + 1] || '')) {
        return parts[idx + 1]
      }
    }
  } catch { /* ignore invalid URL */ }
  return null
}

function summarizePayload(data) {
  if (data === null || data === undefined) return 'empty response'
  if (typeof data !== 'object') return `type=${typeof data}`
  const keys = Object.keys(data).slice(0, 12).join(', ')
  const msg = data.message || data.error || data.detail || data?.data?.message || data?.data?.error || ''
  const nested = data.contents || data.data?.contents || data.videos || data.data?.videos
  const nestedInfo = Array.isArray(nested)
    ? `nested_len=${nested.length}`
    : nested && typeof nested === 'object'
      ? `nested_keys=[${Object.keys(nested).slice(0, 8).join(', ')}]`
      : ''
  const parts = [`keys=[${keys}]`]
  if (nestedInfo) parts.push(nestedInfo)
  if (msg) parts.push(`msg=${String(msg).slice(0, 160)}`)
  if (data.status && typeof data.status !== 'object') parts.push(`status=${String(data.status).slice(0, 40)}`)
  return parts.join(' ')
}

function looksLikeVideoUrl(url) {
  const lower = url.toLowerCase()
  return (
    /\.mp4(\?|$)/i.test(lower) ||
    lower.includes('videoplayback') ||
    lower.includes('googlevideo.com') ||
    lower.includes('/proxy') ||
    lower.includes('rapidapi.com') ||
    lower.includes('render') && lower.includes('video')
  )
}

function collectMediaCandidates(node, out = { videos: [], images: [] }, seen = new Set(), depth = 0, parentKey = '') {
  if (!node || depth > 10 || typeof node === 'string') return out
  if (typeof node === 'object') {
    if (seen.has(node)) return out
    seen.add(node)
  }

  if (Array.isArray(node)) {
    for (const item of node) collectMediaCandidates(item, out, seen, depth + 1, parentKey)
    return out
  }

  const url = typeof node.url === 'string' ? node.url
    : typeof node.downloadUrl === 'string' ? node.downloadUrl
      : typeof node.download_url === 'string' ? node.download_url
        : typeof node.videoUrl === 'string' ? node.videoUrl
          : typeof node.video_url === 'string' ? node.video_url
            : typeof node.mediaUrl === 'string' ? node.mediaUrl
              : typeof node.renderUrl === 'string' ? node.renderUrl
                : typeof node.streamUrl === 'string' ? node.streamUrl
                  : typeof node.fileUrl === 'string' ? node.fileUrl
                    : typeof node.downloadLink === 'string' ? node.downloadLink
                      : typeof node.src === 'string' ? node.src
                        : typeof node.link === 'string' ? node.link
                          : null

  const mime = String(node.mimeType || node.mime_type || node.mimetype || node.contentType || node.type || '').toLowerCase()
  const ext = String(node.extension || node.ext || node.format || '').toLowerCase()
  const label = String(node.quality || node.qualityLabel || node.label || node.resolution || '').toLowerCase()
  const hasAudio = node.hasAudio !== false && node.audio !== false && !mime.includes('video/webm') && !parentKey.toLowerCase().includes('videoonly')
  const height = Number(node.height || label.match(/(\d{3,4})p/)?.[1] || 0)

  if (url && /^https?:\/\//i.test(url)) {
    const lower = url.toLowerCase()
    const isAudioOnly = mime.startsWith('audio/') || ['mp3', 'm4a', 'opus', 'wav'].includes(ext)
    const isImage = !isAudioOnly && (mime.includes('image/') || ['jpg', 'jpeg', 'png', 'webp'].includes(ext) || /\.(jpe?g|png|webp)(\?|$)/i.test(lower))
    const isVideo = !isAudioOnly && !isImage && (
      mime.includes('video/') ||
      ext === 'mp4' ||
      ext === 'webm' ||
      label === 'hd' ||
      label === 'sd' ||
      parentKey.toLowerCase().includes('video') ||
      looksLikeVideoUrl(url)
    )
    if (isVideo) {
      out.videos.push({
        url,
        height,
        hasAudio,
        isMp4: mime.includes('mp4') || ext === 'mp4' || /\.mp4(\?|$)/i.test(lower) || !mime.includes('webm')
      })
    } else if (isImage) {
      out.images.push({ url, width: Number(node.width || 0) })
    }
  }

  for (const [field, h] of [['hd_url', 720], ['sd_url', 360], ['hd', 720], ['sd', 360]]) {
    if (typeof node[field] === 'string' && /^https?:\/\//i.test(node[field])) {
      out.videos.push({ url: node[field], height: h, hasAudio: true, isMp4: true })
    }
  }

  for (const [k, v] of Object.entries(node)) {
    if (['thumbnails', 'thumbnail', 'avatar', 'avatars', 'subtitles', 'captions', 'transcript'].includes(k)) continue
    if (v && typeof v === 'object') collectMediaCandidates(v, out, seen, depth + 1, k)
  }
  return out
}

function rankVideos(candidates) {
  const unique = []
  const seen = new Set()
  for (const item of candidates) {
    if (seen.has(item.url)) continue
    seen.add(item.url)
    unique.push(item)
  }
  return unique.sort((a, b) => {
    const aScore = (a.hasAudio ? 1000 : 0) + (a.isMp4 ? 500 : 0) + (a.height > 0 && a.height <= 720 ? a.height : a.height ? 200 : 100)
    const bScore = (b.hasAudio ? 1000 : 0) + (b.isMp4 ? 500 : 0) + (b.height > 0 && b.height <= 720 ? b.height : b.height ? 200 : 100)
    return bScore - aScore
  })
}

async function fetchMediaBuffer(url, maxBytes = MAX_BYTES) {
  const res = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(60000),
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*' }
  })
  if (!res.ok) throw new Error(`Media HTTP ${res.status}`)
  const declared = Number(res.headers.get('content-length') || 0)
  if (declared && declared > maxBytes) {
    throw new Error(`File too large (${(declared / 1024 / 1024).toFixed(1)} MB)`)
  }
  const buffer = Buffer.from(await res.arrayBuffer())
  if (!buffer.length) throw new Error('Empty media response')
  if (buffer.length > maxBytes) {
    throw new Error(`File too large (${(buffer.length / 1024 / 1024).toFixed(1)} MB)`)
  }
  const contentType = (res.headers.get('content-type') || '').toLowerCase().split(';')[0]
  return { buffer, contentType }
}

export async function downloadYouTubeViaRapidApi(input, log = console.log) {
  const cfg = getRapidApiConfig()
  if (!cfg) return null
  const videoId = extractYouTubeVideoId(input)
  if (!videoId) throw new Error('Could not extract YouTube video ID for RapidAPI.')

  const endpoint = `/youtube/v3/video/details?videoId=${encodeURIComponent(videoId)}&renderableFormats=720p,360p,lowres&urlAccess=proxied`
  const apiUrl = new URL(endpoint, `https://${cfg.host}`).href
  log(`[YT] Trying RapidAPI (${cfg.host}) for ${videoId}...`)
  const res = await fetch(apiUrl, {
    method: 'GET',
    signal: AbortSignal.timeout(45000),
    headers: {
      'X-RapidAPI-Key': cfg.key,
      'X-RapidAPI-Host': cfg.host,
      Accept: 'application/json'
    }
  })
  const rawText = await res.text()
  let data = null
  try { data = JSON.parse(rawText) } catch { data = null }
  if (!res.ok) {
    throw new Error(`RapidAPI HTTP ${res.status}: ${data?.message || data?.error || rawText.slice(0, 160) || 'request failed'}`)
  }

  const title = String(data?.title || data?.data?.title || data?.contents?.title || 'YouTube Video').trim()
  const preferredPool = [
    ...(Array.isArray(data?.renderableVideos) ? data.renderableVideos : []),
    ...(Array.isArray(data?.data?.renderableVideos) ? data.data.renderableVideos : []),
    ...(Array.isArray(data?.contents?.renderableVideos) ? data.contents.renderableVideos : [])
  ]
  const rendered = collectMediaCandidates(preferredPool, { videos: [], images: [] }, new Set(), 0, 'renderableVideos').videos
  const all = collectMediaCandidates(data).videos
  const ranked = rankVideos(rendered.length ? rendered : all)
  if (!ranked.length) {
    log(`[YT] RapidAPI debug: ${summarizePayload(data)}`)
    throw new Error(`RapidAPI returned no downloadable YouTube video URL (${summarizePayload(data)}).`)
  }

  let lastErr = null
  for (const candidate of ranked.slice(0, 3)) {
    try {
      const { buffer, contentType } = await fetchMediaBuffer(candidate.url)
      if (buffer.length < 10_000) throw new Error('Video response too small')
      log(`[YT] RapidAPI ready (${(buffer.length / 1024 / 1024).toFixed(2)} MB): ${title}`)
      return {
        buffer,
        title,
        mimetype: contentType.startsWith('video/') ? contentType : 'video/mp4',
        extension: 'mp4',
        source: 'rapidapi'
      }
    } catch (err) {
      lastErr = err
    }
  }
  throw new Error(`RapidAPI video fetch failed: ${lastErr?.message || 'unknown'}`)
}

export async function downloadFacebookViaRapidApi(url, log = console.log) {
  const cfg = getRapidApiConfig()
  if (!cfg) return null

  const customPath = String(process.env.RAPIDAPI_FB_PATH || '').trim()
  if (!customPath) {
    throw new Error('Set RAPIDAPI_FB_PATH in Render Environment Variables to enable RapidAPI Facebook fallback.')
  }
  const sep = customPath.includes('?') ? '&' : '?'
  const pathWithQuery = `${customPath.startsWith('/') ? '' : '/'}${customPath}${sep}url=${encodeURIComponent(url)}`
  const apiUrl = new URL(pathWithQuery, `https://${cfg.host}`).href

  log(`[FB] Trying RapidAPI (${cfg.host})...`)
  const res = await fetch(apiUrl, {
    method: 'GET',
    signal: AbortSignal.timeout(45000),
    headers: {
      'X-RapidAPI-Key': cfg.key,
      'X-RapidAPI-Host': cfg.host,
      Accept: 'application/json'
    }
  })
  const rawText = await res.text()
  let data = null
  try { data = JSON.parse(rawText) } catch { data = null }
  if (!res.ok) {
    throw new Error(`RapidAPI HTTP ${res.status}: ${data?.message || data?.error || rawText.slice(0, 160) || 'request failed'}`)
  }
  const { videos, images } = collectMediaCandidates(data)
  const rankedVideos = rankVideos(videos)
  let lastErr = null
  if (rankedVideos.length) {
    for (const v of rankedVideos.slice(0, 3)) {
      try {
        const { buffer, contentType } = await fetchMediaBuffer(v.url)
        if (buffer.length < 10_000) continue
        log(`[FB] RapidAPI video ready (${(buffer.length / 1024 / 1024).toFixed(2)} MB)`)
        return {
          items: [{ buffer, isVideo: true, mimetype: contentType.startsWith('video/') ? contentType : 'video/mp4' }],
          source: 'rapidapi'
        }
      } catch (err) { lastErr = err }
    }
  }
  if (images.length) {
    const items = []
    for (const img of images.slice(0, 6)) {
      try {
        const { buffer, contentType } = await fetchMediaBuffer(img.url)
        if (buffer.length < 5_000) continue
        items.push({ buffer, isVideo: false, mimetype: contentType.startsWith('image/') ? contentType : 'image/jpeg' })
      } catch (err) { lastErr = err }
    }
    if (items.length) {
      log(`[FB] RapidAPI photo(s) ready: ${items.length}`)
      return { items, source: 'rapidapi' }
    }
  }
  log(`[FB] RapidAPI debug: ${summarizePayload(data)}`)
  throw lastErr || new Error(`RapidAPI returned no downloadable Facebook media (${summarizePayload(data)}).`)
}
