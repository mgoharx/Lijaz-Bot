// Lightweight anti-ban and reliability helpers for Baileys (inspired by baileys-antiban).
// Zero telemetry, no external network calls.

const FATAL_CODES = new Set([401, 403, 440])

export function classifyDisconnect(statusCode) {
  if (statusCode === 429) {
    return { category: 'rate-limited', shouldReconnect: true, backoffMs: 30_000, message: 'Rate limited by WhatsApp (429). Cooling down before reconnecting.' }
  }
  if (statusCode === 515) {
    return { category: 'recoverable', shouldReconnect: true, backoffMs: 3_000, message: 'WhatsApp requested a stream restart (515).' }
  }
  if (statusCode === 428) {
    return { category: 'recoverable', shouldReconnect: true, backoffMs: 5_000, message: 'Connection closed by WhatsApp (428).' }
  }
  if (statusCode === 440) {
    return { category: 'fatal', shouldReconnect: false, backoffMs: 0, message: 'Connection replaced by another session (440).' }
  }
  if (FATAL_CODES.has(statusCode)) {
    return { category: 'fatal', shouldReconnect: false, backoffMs: 0, message: `Disconnected with fatal code ${statusCode}. Automatic reconnect stopped.` }
  }
  if ([408, 500, 502, 503, 504].includes(statusCode)) {
    return { category: 'recoverable', shouldReconnect: true, backoffMs: 5_000, message: `Temporary disconnect (${statusCode}). Reconnecting.` }
  }
  return { category: 'unknown', shouldReconnect: true, backoffMs: 8_000, message: `Connection closed (${statusCode ?? 'unknown'}). Retrying.` }
}

export function createRateLimiter({ userCooldownMs = 3_000, maxPerMinute = 20, now = Date.now } = {}) {
  const lastUserCall = new Map()
  const globalTimestamps = []

  return {
    allow(senderKey) {
      const t = now()
      // Prune global window older than 60s
      while (globalTimestamps.length && t - globalTimestamps[0] >= 60_000) {
        globalTimestamps.shift()
      }
      if (globalTimestamps.length >= maxPerMinute) {
        return { allowed: false, reason: 'global-limit' }
      }
      const key = String(senderKey || 'unknown')
      const last = lastUserCall.get(key) || 0
      if (t - last < userCooldownMs) {
        return { allowed: false, reason: 'cooldown' }
      }
      lastUserCall.set(key, t)
      globalTimestamps.push(t)
      // Bound map memory
      if (lastUserCall.size > 500) {
        for (const [k, ts] of lastUserCall) {
          if (t - ts > 60_000) lastUserCall.delete(k)
        }
      }
      return { allowed: true }
    }
  }
}

export function sleepJitter(baseMs = 1500, jitterMs = 700) {
  const ms = Math.max(0, Math.floor(baseMs + Math.random() * jitterMs))
  return new Promise(resolve => setTimeout(resolve, ms))
}

export async function humanTyping(sock, jid, durationMs = 450) {
  if (!sock?.sendPresenceUpdate || !jid) return
  try {
    await sock.sendPresenceUpdate('composing', jid)
    await sleepJitter(durationMs, 350)
    await sock.sendPresenceUpdate('paused', jid)
  } catch { /* ignore presence errors */ }
}
