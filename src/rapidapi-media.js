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

function collectMediaCandidates(node, out = { videos: [], images: [] }, seen = new Set(), depth = 0) {
  if (!node || depth > 8 || typeof node === 'string') return out
  if (typeof node === 'object') {
    if (seen.has(node)) return out
    seen.add(node)
  }

  if (Array.isArray(node)) {
    for (const item of node) collectMediaCandidates(item, out, seen, depth + 1)
    return out
  }

  const url = typeof node.url === 'string' ? node.url
    : typeof node.downloadUrl === 'string' ? node.downloadUrl
      : typeof node.download_url === 'string' ? node.download_url
        : typeof node.videoUrl === 'string' ? node.videoUrl
          : typeof node.video_url === 'string' ? node.video_url
            : null

  const mime = String(node.mimeType || node.mimetype || node.contentType || '').toLowerCase()
  const ext = String(node.extension || node.ext || '').toLowerCase()
  const hasAudio = node.hasAudio !== false && !mime.includes('video/webm')
  const height = Number(node.height || String(node.quality || node.label || '').match(/(\d{3,4})p/)?.[1] || 0)

  if (url && /^https?:\/\//i.test(url)) {
    const lower = url.toLowerCase()
    const isVideo = mime.includes('video/') || ext === 'mp4' || /\.mp4(\?|$)/i.test(lower) || node.quality === 'hd' || node.quality === 'sd'
    const isImage = mime.includes('image/') || ['jpg', 'jpeg', 'png', 'webp'].includes(ext) || /\.(jpe?g|png|webp)(\?|$)/i.test(lower)
    if (isVideo) {
      out.videos.push({ url, height, hasAudio, isMp4: mime.includes('mp4') || ext === 'mp4' || /\.mp4(\?|$)/i.test(lower) })
    } else if (isImage) {
      out.images.push({ url, width: Number(node.width || 0) })
    }
  }

  if (typeof node.hd_url === 'string' && /^https?:\/\//i.test(node.hd_url)) {
    out.videos.push({ url: node.hd_url, height: 720, hasAudio: true, isMp4: true })
  }
  if (typeof node.sd_url === 'string' && /^https?:\/\//i.test(node.sd_url)) {
    out.videos.push({ url: node.sd_url, height: 360, hasAudio: true, isMp4: true })
  }

  for (const [k, v] of Object.entries(node)) {
    if (k === 'thumbnails' || k === 'thumbnail' || k === 'avatar') continue
    if (v && typeof v === 'object') collectMediaCandidates(v, out, seen, depth + 1)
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
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    throw new Error(`RapidAPI HTTP ${res.status}: ${data?.message || data?.error || 'request failed'}`)
  }

  const title = String(data?.title || data?.data?.title || 'YouTube Video').trim()
  const preferredPool = [
    ...(Array.isArray(data?.renderableVideos) ? data.renderableVideos : []),
    ...(Array.isArray(data?.data?.renderableVideos) ? data.data.renderableVideos : [])
  ]
  const rendered = collectMediaCandidates(preferredPool).videos
  const all = collectMediaCandidates(data).videos
  const ranked = rankVideos(rendered.length ? rendered : all)
  if (!ranked.length) throw new Error('RapidAPI returned no downloadable YouTube video URL.')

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
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    throw new Error(`RapidAPI HTTP ${res.status}: ${data?.message || data?.error || 'request failed'}`)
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
  throw lastErr || new Error('RapidAPI returned no downloadable Facebook media.')
}
