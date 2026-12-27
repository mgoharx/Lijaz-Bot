const label = value => String(value || '').replace(/[\r\n*_~`]/g, '').trim().slice(0, 48)

export function formatChatReply(text, { botName = 'Lijaz Bot', title = 'Reply' } = {}) {
  if (typeof text !== 'string' || !text.trim()) return text
  // Menu and command directory already have their own Kosem-style header.
  if (text.startsWith('❖ ── ✦ ') || text.startsWith('❖ ─ ✦ ') || text.startsWith('❖ ━━━━ ✦ ')) return text
  const heading = label(title).toUpperCase() || 'REPLY'
  return [
    '❖ ━━━━ ✦ *' + heading + '* ✦ ━━━━ ❖',
    '',
    text.replace(/\r\n/g, '\n').trim(),
    '',
    '╰━━━━━━━━━━━━━━━┈⊷'
  ].join('\n')
}

export function styleOutgoing(value, options) {
  if (typeof value === 'string') return { text: formatChatReply(value, options) }
  if (!value || typeof value !== 'object') return value
  const result = { ...value }
  if (typeof result.text === 'string') result.text = formatChatReply(result.text, options)
  if (typeof result.caption === 'string') {
    const caption = formatChatReply(result.caption, options)
    // Keep WhatsApp image captions within the supported length.
    if (caption.length <= 1024) result.caption = caption
  }
  return result
}
