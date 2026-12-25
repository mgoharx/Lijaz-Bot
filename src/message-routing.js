export function unwrapMessage(message) {
  let current = message
  for (let i = 0; i < 6 && current; i++) {
    const nested = current.ephemeralMessage?.message || current.documentWithCaptionMessage?.message ||
      current.deviceSentMessage?.message
    if (!nested) break
    current = nested
  }
  return current || {}
}

export function isRecentOwnAppend(message, startedAt, now = Date.now()) {
  if (!message.key?.fromMe || !message.messageTimestamp) return false
  const raw = Number(message.messageTimestamp)
  const time = raw < 100000000000 ? raw * 1000 : raw
  return Number.isFinite(time) && time >= startedAt - 10000 && time <= now + 60000
}

export function createBotSender(makeId, limit = 5000) {
  const sent = new Set()
  return {
    isBotMessage: id => Boolean(id && sent.has(id)),
    async send(sock, jid, content, options = {}) {
      const messageId = makeId(sock.user?.id)
      sent.add(messageId)
      while (sent.size > limit) sent.delete(sent.values().next().value)
      return sock.sendMessage(jid, content, { ...options, messageId })
    }
  }
}
