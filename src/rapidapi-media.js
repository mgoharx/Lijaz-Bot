import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ffmpegStatic from 'ffmpeg-static'

const execute = promisify(execFile)
const MAX_BYTES = 64 * 1024 * 1024
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

const MUXED_ITAGS = new Set([18, 22, 37, 38, 43, 44, 45, 46, 59, 78, 82, 83, 84, 85, 92, 93, 94, 95, 96])
const VIDEO_ONLY_ITAGS = new Set([133, 134, 135, 136, 137, 138, 160, 242, 243, 244, 247, 248, 264, 266, 271, 272, 278, 298, 299, 302, 303, 308, 313, 315, 394, 395, 396, 397, 398, 399, 400, 401])
const AUDIO_ONLY_ITAGS = new Set([139, 140, 141, 171, 172, 249, 250, 251, 256, 258, 325, 328])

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

function formatErrValue(val) {
  if (val === null || val === undefined) return ''
  if (typeof val === 'string') return val.slice(0, 260)
  try {
    return JSON.stringify(val).slice(0, 260)
  } catch {
    return String(val).slice(0, 260)
  }
}

function summarizePayload(data) {
  if (data === null || data === undefined) return 'empty response'
  if (typeof data !== 'object') return `type=${typeof data}`
  const keys = Object.keys(data).slice(0, 12).join(', ')
  const rawMsg = data.message ?? data.error ?? data.detail ?? data?.data?.message ?? data?.data?.error ?? ''
  const msg = formatErrValue(rawMsg)
  const nested = data.contents || data.data?.contents || data.videos || data.data?.videos
  const nestedInfo = Array.isArray(nested)
    ? `nested_len=${nested.length}`
    : nested && typeof nested === 'object'
      ? `nested_keys=[${Object.keys(nested).slice(0, 8).join(', ')}]`
      : ''
  const parts = [`keys=[${keys}]`]
  if (nestedInfo) parts.push(nestedInfo)
  if (msg) parts.push(`msg=${msg}`)
  if (data.status && typeof data.status !== 'object') parts.push(`status=${String(data.status).slice(0, 40)}`)
  return parts.join(' ')
}

function extractMediaTitle(data, fallback = '') {
  const candidates = [
    data?.title,
    data?.data?.title,
    data?.contents?.title,
    data?.videoDetails?.title,
    data?.data?.videoDetails?.title,
    data?.metadata?.title,
    data?.caption?.text,
    data?.caption,
    data?.data?.caption?.text,
    data?.data?.caption,
    data?.contents?.caption?.text,
    data?.contents?.caption,
    data?.edge_media_to_caption?.edges?.[0]?.node?.text,
    data?.data?.edge_media_to_caption?.edges?.[0]?.node?.text,
    data?.contents?.edge_media_to_caption?.edges?.[0]?.node?.text,
    data?.description,
    data?.data?.description,
    data?.contents?.description
  ]
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue
    const cleaned = raw.replace(/\s+/g, ' ').trim()
    if (cleaned) return cleaned.slice(0, 140)
  }
  return fallback
}

function getItag(node, url) {
  const raw = Number(node?.itag || 0)
  if (raw > 0) return raw
  try {
    const m = new URL(url).searchParams.get('itag')
    return m ? Number(m) : 0
  } catch {
    return 0
  }
}

function detectAudioState(node, mime, parentKey, itag, url) {
  const parent = parentKey.toLowerCase()
  const lowerUrl = url.toLowerCase()

  if (parent.includes('renderable')) return 'yes'
  if (lowerUrl.includes('/render') || lowerUrl.includes('renderable')) return 'yes'

  if (MUXED_ITAGS.has(itag)) return 'yes'
  if (VIDEO_ONLY_ITAGS.has(itag)) return 'no'

  if (node.hasAudio === true || node.has_audio === true || node.audio === true || node.withAudio === true) return 'yes'
  if (node.hasAudio === false || node.has_audio === false || node.audio === false || node.withAudio === false || node.hasAudio === 0) return 'no'

  if (typeof node.audioChannels === 'number' && node.audioChannels > 0) return 'yes'
  if (node.audioChannels === 0 || (node.audioChannels === null && 'audioChannels' in node)) return 'no'

  if (typeof node.audioQuality === 'string' && node.audioQuality.trim()) return 'yes'
  if (node.audioQuality === null && 'audioQuality' in node) return 'no'

  const acodec = String(node.audioCodec || node.acodec || '').toLowerCase()
  if (acodec && acodec !== 'none' && acodec !== 'null') return 'yes'
  if (acodec === 'none') return 'no'

  if (mime.includes('codecs=')) {
    if (/(mp4a|aac|opus|vorbis|ec-3|ac-3)/i.test(mime)) return 'yes'
    return 'no'
  }

  if (parent.includes('videoonly') || parent.includes('adaptive')) return 'no'
  return 'unknown'
}

function looksLikeVideoUrl(url) {
  const lower = url.toLowerCase()
  return (
    /\.mp4(\?|$)/i.test(lower) ||
    lower.includes('videoplayback') ||
    lower.includes('googlevideo.com') ||
    lower.includes('/proxy') ||
    lower.includes('rapidapi.com') ||
    (lower.includes('render') && lower.includes('video'))
  )
}

function collectMediaCandidates(node, out = { videos: [], audios: [], images: [] }, seen = new Set(), depth = 0, parentKey = '') {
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
  const height = Number(node.height || label.match(/(\d{3,4})p/)?.[1] || 0)
  const parent = parentKey.toLowerCase()

  if (url && /^https?:\/\//i.test(url)) {
    const lower = url.toLowerCase()
    const itag = getItag(node, url)
    const isAudioOnly = (
      AUDIO_ONLY_ITAGS.has(itag) ||
      mime.startsWith('audio/') ||
      ['mp3', 'm4a', 'opus', 'wav', 'aac'].includes(ext) ||
      (parent.includes('audio') && !mime.includes('video/'))
    )
    const isImage = !isAudioOnly && (
      mime.includes('image/') ||
      ['jpg', 'jpeg', 'png', 'webp'].includes(ext) ||
      /\.(jpe?g|png|webp)(\?|$)/i.test(lower)
    )
    const isVideo = !isAudioOnly && !isImage && (
      mime.includes('video/') ||
      ext === 'mp4' ||
      ext === 'webm' ||
      label === 'hd' ||
      label === 'sd' ||
      parent.includes('video') ||
      parent.includes('renderable') ||
      looksLikeVideoUrl(url)
    )

    if (isAudioOnly) {
      out.audios.push({
        url,
        itag,
        isM4a: mime.includes('mp4') || mime.includes('m4a') || ext === 'm4a' || [139, 140, 141].includes(itag),
        bitrate: Number(node.bitrate || node.averageBitrate || (lower.includes('itag=140') ? 128000 : 0))
      })
    } else if (isVideo) {
      const audioState = detectAudioState(node, mime, parentKey, itag, url)
      out.videos.push({
        url,
        height,
        itag,
        audioState,
        hasAudio: audioState === 'yes',
        isMp4: mime.includes('mp4') || ext === 'mp4' || /\.mp4(\?|$)/i.test(lower) || !mime.includes('webm')
      })
    } else if (isImage) {
      out.images.push({ url, width: Number(node.width || 0) })
    }
  }

  for (const [field, h] of [['hd_url', 720], ['sd_url', 360], ['hd', 720], ['sd', 360]]) {
    if (typeof node[field] === 'string' && /^https?:\/\//i.test(node[field])) {
      out.videos.push({ url: node[field], height: h, itag: 0, audioState: 'yes', hasAudio: true, isMp4: true })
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
    const audioRank = (x) => (x.audioState === 'yes' ? 10000 : x.audioState === 'unknown' ? 2000 : 0)
    const heightRank = (x) => (x.height > 0 && x.height <= 720 ? x.height : x.height ? 200 : 100)
    const aScore = audioRank(a) + (a.isMp4 ? 500 : 0) + heightRank(a)
    const bScore = audioRank(b) + (b.isMp4 ? 500 : 0) + heightRank(b)
    return bScore - aScore
  })
}

function rankAudios(candidates) {
  const unique = []
  const seen = new Set()
  for (const item of candidates) {
    if (seen.has(item.url)) continue
    seen.add(item.url)
    unique.push(item)
  }
  return unique.sort((a, b) => {
    const aScore = (a.isM4a ? 10000 : 0) + (a.bitrate || 0) / 1000
    const bScore = (b.isM4a ? 10000 : 0) + (b.bitrate || 0) / 1000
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

async function bufferHasAudioStream(videoBuffer) {
  if (!ffmpegStatic) return true
  const dir = await mkdtemp(join(tmpdir(), 'lijaz-probe-'))
  try {
    const vPath = join(dir, 'input.mp4')
    await writeFile(vPath, videoBuffer)
    let stderr = ''
    try {
      await execute(ffmpegStatic, ['-hide_banner', '-i', vPath], { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true })
    } catch (err) {
      stderr = String(err?.stderr || '')
    }
    return /Stream #\d+:\d+.*Audio:/i.test(stderr)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

async function mergeVideoAndAudio(videoBuffer, audioBuffer) {
  if (!ffmpegStatic) throw new Error('ffmpeg-static not available for audio merge')
  const dir = await mkdtemp(join(tmpdir(), 'lijaz-rapid-merge-'))
  try {
    const vPath = join(dir, 'video.mp4')
    const aPath = join(dir, 'audio.m4a')
    const outPath = join(dir, 'out.mp4')
    await writeFile(vPath, videoBuffer)
    await writeFile(aPath, audioBuffer)
    try {
      // Fast stream copy (~1s, zero re-encoding, preserves original AAC audio)
      await execute(ffmpegStatic, [
        '-y', '-i', vPath, '-i', aPath,
        '-c:v', 'copy',
        '-c:a', 'copy',
        '-movflags', '+faststart',
        '-shortest',
        outPath
      ], { timeout: 60000, maxBuffer: 2 * 1024 * 1024, windowsHide: true })
    } catch {
      // Fallback: re-encode non-AAC audio (e.g. Opus/WebM) with generous timeout for cloud CPUs
      await execute(ffmpegStatic, [
        '-y', '-i', vPath, '-i', aPath,
        '-c:v', 'copy',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-movflags', '+faststart',
        '-shortest',
        outPath
      ], { timeout: 180000, maxBuffer: 2 * 1024 * 1024, windowsHide: true })
    }
    const merged = await readFile(outPath)
    if (!merged.length || merged.length > MAX_BYTES) {
      throw new Error(`Merged video invalid or too large (${(merged.length / 1024 / 1024).toFixed(1)} MB)`)
    }
    return merged
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

async function fetchYouTubeEndpoint(cfg, videoId, extraQuery, log) {
  const endpoint = `/youtube/v3/video/details?videoId=${encodeURIComponent(videoId)}&renderableFormats=720p,360p,lowres&urlAccess=proxied${extraQuery}`
  const apiUrl = new URL(endpoint, `https://${cfg.host}`).href
  log(`[YT] Trying RapidAPI (${cfg.host}) for ${videoId}${extraQuery ? ` (${extraQuery.slice(1)})` : ''}...`)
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
  return { res, rawText, data }
}

export async function downloadYouTubeViaRapidApi(input, log = console.log) {
  const cfg = getRapidApiConfig()
  if (!cfg) return null
  const videoId = extractYouTubeVideoId(input)
  if (!videoId) throw new Error('Could not extract YouTube video ID for RapidAPI.')

  let { res, rawText, data } = await fetchYouTubeEndpoint(cfg, videoId, '', log)
  if (!res.ok) {
    throw new Error(`RapidAPI HTTP ${res.status}: ${formatErrValue(data?.message || data?.error || rawText) || 'request failed'}`)
  }

  // If RapidAPI hit YouTube bot_check on its default country proxy, retry once with countryCode=US
  if (data?.error && String(data.error.code || data.error.message || '').toLowerCase().includes('bot_check')) {
    log(`[YT] RapidAPI hit bot_check (${formatErrValue(data.error)}) — retrying with countryCode=US...`)
    const retry = await fetchYouTubeEndpoint(cfg, videoId, '&countryCode=US', log)
    if (retry.res.ok && retry.data) {
      res = retry.res
      rawText = retry.rawText
      data = retry.data
    }
  }

  if (data?.error) {
    const errText = formatErrValue(data.error)
    log(`[YT] RapidAPI error: ${errText}`)
    throw new Error(`RapidAPI YouTube error: ${errText}`)
  }

  const title = extractMediaTitle(data, 'YouTube Video')
  const preferredPool = [
    ...(Array.isArray(data?.renderableVideos) ? data.renderableVideos : []),
    ...(Array.isArray(data?.data?.renderableVideos) ? data.data.renderableVideos : []),
    ...(Array.isArray(data?.contents?.renderableVideos) ? data.contents.renderableVideos : [])
  ]
  const rendered = collectMediaCandidates(preferredPool, { videos: [], audios: [], images: [] }, new Set(), 0, 'renderableVideos')
  const all = collectMediaCandidates(data)
  const rankedVideos = rankVideos([...rendered.videos, ...all.videos])
  const rankedAudios = rankAudios(all.audios)

  if (!rankedVideos.length) {
    const info = summarizePayload(data)
    log(`[YT] RapidAPI debug: ${info}`)
    throw new Error(`RapidAPI returned no downloadable YouTube video URL (${info}).`)
  }

  log(`[YT] RapidAPI found ${rankedVideos.length} video(s), ${rankedAudios.length} audio(s)`)

  const verifiedWithAudio = rankedVideos.filter(c => c.audioState === 'yes')
  const tryOrder = verifiedWithAudio.length ? verifiedWithAudio : rankedVideos

  let lastErr = null
  for (const candidate of tryOrder.slice(0, 3)) {
    try {
      log(`[YT] RapidAPI picking: ${candidate.height || '?'}p audio=${candidate.audioState} itag=${candidate.itag || '-'} mp4=${candidate.isMp4}`)
      const { buffer, contentType } = await fetchMediaBuffer(candidate.url)
      if (buffer.length < 10_000) throw new Error('Video response too small')

      let finalBuffer = buffer
      const hasAudio = await bufferHasAudioStream(buffer)
      if (!hasAudio) {
        log('[YT] ⚠️ Downloaded video has NO audio track!')
        if (rankedAudios.length && ffmpegStatic) {
          try {
            log(`[YT] Merging separate audio (${rankedAudios[0].itag || 'audio'}) via ffmpeg...`)
            const audioRes = await fetchMediaBuffer(rankedAudios[0].url, 25 * 1024 * 1024)
            finalBuffer = await mergeVideoAndAudio(buffer, audioRes.buffer)
            log(`[YT] ffmpeg merge complete (${(finalBuffer.length / 1024 / 1024).toFixed(2)} MB)`)
          } catch (mergeErr) {
            log(`[YT] ❌ Audio merge failed: ${mergeErr?.message || mergeErr}`)
          }
        }
      }

      log(`[YT] RapidAPI ready (${(finalBuffer.length / 1024 / 1024).toFixed(2)} MB, audio=${hasAudio || finalBuffer !== buffer}): ${title}`)
      return {
        buffer: finalBuffer,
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

async function fetchFacebookEndpoint(cfg, customPath, url, withRenderable, log) {
  const sep = customPath.includes('?') ? '&' : '?'
  const extraParams = withRenderable && !customPath.includes('renderableFormats') ? '&renderableFormats=720p,360p,lowres' : ''
  const pathWithQuery = `${customPath.startsWith('/') ? '' : '/'}${customPath}${sep}url=${encodeURIComponent(url)}${extraParams}`
  const apiUrl = new URL(pathWithQuery, `https://${cfg.host}`).href

  log(`[FB] Trying RapidAPI (${cfg.host}) via ${customPath}${withRenderable ? ' (+render)' : ''}...`)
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
  return { res, rawText, data }
}

export async function downloadFacebookViaRapidApi(url, log = console.log) {
  const cfg = getRapidApiConfig()
  if (!cfg) return null

  const customPath = String(process.env.RAPIDAPI_FB_PATH || '/facebook/v3/post/details').trim()
  let { res, rawText, data } = await fetchFacebookEndpoint(cfg, customPath, url, true, log)

  if (!res.ok) {
    throw new Error(`RapidAPI HTTP ${res.status}: ${formatErrValue(data?.message || data?.error || rawText) || 'request failed'}`)
  }

  // If Facebook explicitly requires login, fail immediately without wasting a second API request
  if (data?.error && String(data.error.code || data.error.message || '').toLowerCase().includes('signin_required')) {
    throw new Error('This Facebook post requires login (not public). Try a public Facebook video/reel/post.')
  }

  // If the API returned another error object when renderableFormats was requested, retry once without it
  if (data?.error && !customPath.includes('renderableFormats')) {
    log(`[FB] RapidAPI error with renderableFormats: ${formatErrValue(data.error)} — retrying plain...`)
    const retry = await fetchFacebookEndpoint(cfg, customPath, url, false, log)
    if (retry.res.ok && retry.data && !retry.data.error) {
      res = retry.res
      rawText = retry.rawText
      data = retry.data
    } else if (retry.data?.error) {
      data = retry.data
    }
  }

  const { videos, audios, images } = collectMediaCandidates(data)
  const rankedVideos = rankVideos(videos)
  const rankedAudios = rankAudios(audios)
  let lastErr = null

  if (rankedVideos.length) {
    log(`[FB] RapidAPI found ${rankedVideos.length} video(s), ${rankedAudios.length} audio(s)`)
    for (const v of rankedVideos.slice(0, 3)) {
      try {
        const { buffer, contentType } = await fetchMediaBuffer(v.url)
        if (buffer.length < 10_000) continue
        let finalBuffer = buffer
        const hasAudio = await bufferHasAudioStream(buffer)
        if (!hasAudio && rankedAudios.length && ffmpegStatic) {
          try {
            const audioRes = await fetchMediaBuffer(rankedAudios[0].url, 25 * 1024 * 1024)
            finalBuffer = await mergeVideoAndAudio(buffer, audioRes.buffer)
          } catch { /* keep video if merge fails */ }
        }
        log(`[FB] RapidAPI video ready (${(finalBuffer.length / 1024 / 1024).toFixed(2)} MB)`)
        return {
          items: [{ buffer: finalBuffer, isVideo: true, mimetype: contentType.startsWith('video/') ? contentType : 'video/mp4' }],
          title: extractMediaTitle(data, 'Facebook Video'),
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
      return { items, title: extractMediaTitle(data, 'Facebook Photo'), source: 'rapidapi' }
    }
  }
  const info = summarizePayload(data)
  log(`[FB] RapidAPI debug: ${info}`)
  if (data?.error) {
    throw new Error(`RapidAPI Facebook error: ${formatErrValue(data.error)}`)
  }
  throw lastErr || new Error(`RapidAPI returned no downloadable Facebook media (${info}).`)
}

export function extractInstagramShortcode(input) {
  const raw = String(input || '').trim()
  const match = raw.match(/instagram\.com\/(?:[^/\s]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i)
  if (match?.[1]) return match[1]
  return /^[A-Za-z0-9_-]{8,20}$/.test(raw) ? raw : null
}

async function fetchInstagramEndpoint(cfg, shortcode, withRenderable, log) {
  const extra = withRenderable ? '&renderableFormats=720p,360p,lowres' : ''
  const endpoint = `/instagram/v3/media/post/details?shortcode=${encodeURIComponent(shortcode)}${extra}`
  const apiUrl = new URL(endpoint, `https://${cfg.host}`).href

  log(`[IG] Trying RapidAPI (${cfg.host}) for ${shortcode}${withRenderable ? ' (+render)' : ''}...`)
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
  return { res, rawText, data }
}

export async function downloadInstagramViaRapidApi(url, log = console.log) {
  const cfg = getRapidApiConfig()
  if (!cfg) return null

  const shortcode = extractInstagramShortcode(url)
  if (!shortcode) throw new Error('Could not extract Instagram shortcode for RapidAPI.')

  let { res, rawText, data } = await fetchInstagramEndpoint(cfg, shortcode, true, log)
  if (!res.ok) {
    throw new Error(`RapidAPI HTTP ${res.status}: ${formatErrValue(data?.message || data?.error || rawText) || 'request failed'}`)
  }

  if (data?.error && String(data.error.code || data.error.message || '').toLowerCase().includes('signin_required')) {
    throw new Error('This Instagram post requires login (private or restricted).')
  }

  if (data?.error) {
    log(`[IG] RapidAPI error with renderableFormats: ${formatErrValue(data.error)} — retrying plain...`)
    const retry = await fetchInstagramEndpoint(cfg, shortcode, false, log)
    if (retry.res.ok && retry.data && !retry.data.error) {
      res = retry.res
      rawText = retry.rawText
      data = retry.data
    } else if (retry.data?.error) {
      data = retry.data
    }
  }

  if (data?.error) {
    throw new Error(`RapidAPI Instagram error: ${formatErrValue(data.error)}`)
  }

  const { videos, audios, images } = collectMediaCandidates(data)
  const rankedVideos = rankVideos(videos)
  const rankedAudios = rankAudios(audios)
  let lastErr = null

  if (rankedVideos.length) {
    log(`[IG] RapidAPI found ${rankedVideos.length} video(s), ${rankedAudios.length} audio(s)`)
    for (const v of rankedVideos.slice(0, 3)) {
      try {
        const { buffer, contentType } = await fetchMediaBuffer(v.url)
        if (buffer.length < 10_000) continue
        let finalBuffer = buffer
        const hasAudio = await bufferHasAudioStream(buffer)
        if (!hasAudio && rankedAudios.length && ffmpegStatic) {
          try {
            const audioRes = await fetchMediaBuffer(rankedAudios[0].url, 25 * 1024 * 1024)
            finalBuffer = await mergeVideoAndAudio(buffer, audioRes.buffer)
          } catch { /* keep video if merge fails */ }
        }
        log(`[IG] RapidAPI video ready (${(finalBuffer.length / 1024 / 1024).toFixed(2)} MB)`)
        return {
          items: [{ buffer: finalBuffer, isVideo: true, mimetype: contentType.startsWith('video/') ? contentType : 'video/mp4' }],
          title: extractMediaTitle(data, 'Instagram Video'),
          source: 'rapidapi'
        }
      } catch (err) { lastErr = err }
    }
  }

  const slideImages = extractInstagramPostImages(data)
  if (slideImages.length) {
    log(`[IG] RapidAPI found ${slideImages.length} unique photo slide(s)`)
    const items = []
    for (const imgUrl of slideImages.slice(0, 12)) {
      try {
        const { buffer, contentType } = await fetchMediaBuffer(imgUrl)
        if (buffer.length < 5_000) continue
        items.push({ buffer, isVideo: false, mimetype: contentType.startsWith('image/') ? contentType : 'image/jpeg' })
      } catch (err) { lastErr = err }
    }
    if (items.length) {
      log(`[IG] RapidAPI photo(s) ready: ${items.length}`)
      return { items, title: extractMediaTitle(data, 'Instagram Post'), source: 'rapidapi' }
    }
  }

  if (images.length) {
    const bestSingle = [...images].sort((a, b) => (b.width || 0) - (a.width || 0))[0]
    try {
      const { buffer, contentType } = await fetchMediaBuffer(bestSingle.url)
      if (buffer.length >= 5_000) {
        log('[IG] RapidAPI photo(s) ready: 1')
        return {
          items: [{ buffer, isVideo: false, mimetype: contentType.startsWith('image/') ? contentType : 'image/jpeg' }],
          title: extractMediaTitle(data, 'Instagram Photo'),
          source: 'rapidapi'
        }
      }
    } catch (err) { lastErr = err }
  }

  const info = summarizePayload(data)
  log(`[IG] RapidAPI debug: ${info}`)
  throw lastErr || new Error(`RapidAPI returned no downloadable Instagram media (${info}).`)
}

function getBestImageCandidate(candidates) {
  let best = null
  let bestScore = -1
  for (const item of candidates || []) {
    const url = typeof item === 'string' ? item
      : item?.url || item?.src || item?.display_url || null
    if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue
    const w = Number(item?.width || item?.config_width || 0)
    const h = Number(item?.height || item?.config_height || 0)
    const score = w && h ? w * h : w || h || 0
    if (score > bestScore || (score === bestScore && !best)) {
      best = url
      bestScore = score
    }
  }
  return best
}

function pickBestImageFromSlide(slide) {
  if (!slide || typeof slide !== 'object') return null
  const node = slide.node && typeof slide.node === 'object' ? slide.node : slide

  if (typeof node.display_url === 'string' && /^https?:\/\//i.test(node.display_url)) {
    return node.display_url
  }

  const fromVersions = getBestImageCandidate(node.image_versions2?.candidates)
  if (fromVersions) return fromVersions

  const fromResources = getBestImageCandidate(node.display_resources)
  if (fromResources) return fromResources

  const fromThumbnails = getBestImageCandidate(node.thumbnail_resources)
  if (fromThumbnails) return fromThumbnails

  const fromImages = getBestImageCandidate(Array.isArray(node.images) ? node.images : null)
  if (fromImages) return fromImages

  const nested = collectMediaCandidates(node, { videos: [], audios: [], images: [] }, new Set(), 0, '').images
  if (nested.length) {
    return nested.sort((a, b) => (b.width || 0) - (a.width || 0))[0].url
  }
  return null
}

function findInstagramSlides(node, depth = 0, seen = new Set()) {
  if (!node || typeof node !== 'object' || depth > 6 || seen.has(node)) return null
  seen.add(node)

  const sidecarEdges = node.edge_sidecar_to_children?.edges
  if (Array.isArray(sidecarEdges) && sidecarEdges.length) return sidecarEdges

  for (const key of ['carousel_media', 'slides', 'children']) {
    if (Array.isArray(node[key]) && node[key].length) return node[key]
  }

  if (Array.isArray(node.contents) && node.contents.length) {
    const first = node.contents[0]
    if (first && typeof first === 'object' && (first.image_versions2 || first.display_url || first.display_resources || first.images || first.node)) {
      return node.contents
    }
  }

  for (const key of ['data', 'item', 'media', 'post', 'contents']) {
    if (node[key] && typeof node[key] === 'object') {
      const found = findInstagramSlides(node[key], depth + 1, seen)
      if (found) return found
    }
  }
  return null
}

function extractInstagramPostImages(data) {
  const slides = findInstagramSlides(data)
  const urls = []
  const seen = new Set()

  if (Array.isArray(slides) && slides.length) {
    for (const slide of slides) {
      const bestUrl = pickBestImageFromSlide(slide)
      if (bestUrl && !seen.has(bestUrl)) {
        seen.add(bestUrl)
        urls.push(bestUrl)
      }
    }
    if (urls.length) return urls
  }

  const singleRoot = data?.data?.item || data?.data || data?.contents || data
  const single = pickBestImageFromSlide(singleRoot)
  if (single) return [single]

  return []
}

const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'webm', 'm4v', '3gp'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp'])
const EXT_MIMES = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  m4v: 'video/mp4',
  '3gp': 'video/3gpp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp'
}

export function getDiskwalaRapidApiConfig(env = process.env) {
  const key = String(env.RAPIDAPI_DISKWALA_KEY || env.RAPIDAPI_KEY || '').trim()
  const host = String(env.RAPIDAPI_DISKWALA_HOST || '').trim()
  return key && host ? { key, host } : null
}

export function diskwalaUrl(text) {
  const raw = String(text || '').trim()
  const match = raw.match(/https?:\/\/[^\s]+/i)
  if (!match) return null
  const candidate = match[0].replace(/[),.;!?]+$/, '')
  try {
    const parsed = new URL(candidate)
    const host = parsed.hostname.toLowerCase()
    if (host === 'diskwala.com' || host.endsWith('.diskwala.com')) return candidate
  } catch { /* ignore invalid URL */ }
  return null
}

function inferExtensionFromNameOrUrl(name, url) {
  const candidates = [String(name || '')]
  try {
    const parsed = new URL(String(url || ''))
    candidates.push(parsed.searchParams.get('filename') || '', parsed.pathname || '')
  } catch { /* ignore invalid URL */ }
  for (const item of candidates) {
    const m = item.toLowerCase().match(/\.([a-z0-9]{2,5})(?:$|\?|#)/)
    if (m?.[1]) return m[1]
  }
  return ''
}

export async function downloadDiskwala(inputUrl, options = {}) {
  const env = options.env || process.env
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const log = options.log || console.log
  const targetUrl = diskwalaUrl(inputUrl)
  if (!targetUrl) {
    throw new Error('Please provide a valid Diskwala link.')
  }

  const cfg = getDiskwalaRapidApiConfig(env)
  if (!cfg) {
    throw new Error('Diskwala RapidAPI is not configured (set RAPIDAPI_DISKWALA_HOST and RAPIDAPI_KEY or RAPIDAPI_DISKWALA_KEY).')
  }

  const apiUrl = new URL('/api/diskwala/extract', `https://${cfg.host}`).href
  log(`[DW] Calling RapidAPI (${cfg.host})...`)
  const res = await fetchImpl(apiUrl, {
    method: 'POST',
    signal: AbortSignal.timeout(45000),
    headers: {
      'X-RapidAPI-Key': cfg.key,
      'X-RapidAPI-Host': cfg.host,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({ url: targetUrl })
  })

  const rawText = await res.text()
  let data = null
  try { data = JSON.parse(rawText) } catch { data = null }

  if (!res.ok) {
    const detail = formatErrValue(data?.message || data?.error || rawText) || 'request failed'
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Diskwala RapidAPI HTTP ${res.status}: ${detail} (check your subscription to Diskwala Downloader on RapidAPI)`)
    }
    throw new Error(`Diskwala RapidAPI HTTP ${res.status}: ${detail}`)
  }

  if (data?.success === false) {
    throw new Error(`Diskwala error: ${formatErrValue(data?.message || data?.error) || 'extraction failed'}`)
  }

  const file = data?.file || data?.data?.file || data
  const downloadUrl = String(
    file?.download_url || file?.downloadUrl || data?.download_url || data?.downloadUrl || ''
  ).trim()
  if (!downloadUrl || !/^https?:\/\//i.test(downloadUrl)) {
    throw new Error(`Diskwala returned no downloadable link (${summarizePayload(data)}).`)
  }

  const mediaRes = await fetchImpl(downloadUrl, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(60000),
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*' }
  })
  if (!mediaRes.ok) throw new Error(`Diskwala media HTTP ${mediaRes.status}`)
  const declared = Number(mediaRes.headers?.get?.('content-length') || 0)
  if (declared && declared > MAX_BYTES) {
    throw new Error(`File too large (${(declared / 1024 / 1024).toFixed(1)} MB)`)
  }
  const buffer = Buffer.from(await mediaRes.arrayBuffer())
  if (!buffer.length) throw new Error('Empty Diskwala media response')
  if (buffer.length > MAX_BYTES) {
    throw new Error(`File too large (${(buffer.length / 1024 / 1024).toFixed(1)} MB)`)
  }

  const contentType = String(mediaRes.headers?.get?.('content-type') || '').toLowerCase().split(';')[0].trim()
  const fileName = String(file?.name || '').trim() || 'diskwala-media'
  let extension = String(file?.extension || '').toLowerCase().replace(/^\./, '').trim()
  if (!extension) extension = inferExtensionFromNameOrUrl(fileName, downloadUrl)
  if (!extension && contentType.includes('/')) {
    const sub = contentType.split('/')[1].split('+')[0]
    if (sub === 'jpeg') extension = 'jpg'
    else if (sub === 'quicktime') extension = 'mov'
    else extension = sub
  }

  const isVideo = VIDEO_EXTS.has(extension) || contentType.startsWith('video/')
  const isImage = !isVideo && (IMAGE_EXTS.has(extension) || contentType.startsWith('image/'))
  const mimetype = (isVideo && contentType.startsWith('video/')) || (isImage && contentType.startsWith('image/'))
    ? contentType
    : (EXT_MIMES[extension] || (contentType && contentType !== 'application/octet-stream' ? contentType : (isVideo ? 'video/mp4' : isImage ? 'image/jpeg' : 'application/octet-stream')))

  return {
    buffer,
    isVideo,
    isImage,
    mimetype,
    fileName,
    extension: extension || (isVideo ? 'mp4' : isImage ? 'png' : 'bin'),
    size: Number(file?.size || buffer.length),
    title: fileName,
    source: 'rapidapi'
  }
}
