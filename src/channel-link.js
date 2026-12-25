export function parseChannelUrl(value) {
  try {
    const url = new URL(String(value || '').trim())
    if (url.protocol !== 'https:' || !['whatsapp.com', 'www.whatsapp.com'].includes(url.hostname)) return null
    const match = url.pathname.match(/^\/channel\/([a-zA-Z0-9]+)\/?$/)
    return match ? { code: match[1], url: 'https://whatsapp.com/channel/' + match[1] } : null
  } catch { return null }
}

export function createChannelDecorator({ now = Date.now } = {}) {
  let cached
  let retryAfter = 0
  return async function decorate(value, { sock, config, command }) {
    if (!['ping', 'menu', 'uptime', 'about', 'allcmds', 'boot'].includes(command) || !value || typeof value !== 'object') return value
    const channel = config.channel || {}
    const link = parseChannelUrl(channel.url)
    if (!link) return value
    const result = { ...value }
    const field = typeof result.caption === 'string' ? 'caption' : typeof result.text === 'string' ? 'text' : null
    if (!field) return value
    if (field === 'text') result.linkPreview = null
    if (!cached && now() >= retryAfter) {
      try {
        const metadata = await sock.newsletterMetadata('invite', link.code)
        if (/^\d+@newsletter$/.test(metadata?.id || '')) cached = metadata
        else retryAfter = now() + 60000
      } catch { retryAfter = now() + 60000 }
    }
    if (cached) {
      const name = channel.name || cached.name || config.botName
      result.contextInfo = {
        ...result.contextInfo,
        forwardingScore: 1,
        isForwarded: true,
        forwardedNewsletterMessageInfo: {
          newsletterJid: cached.id,
          newsletterName: String(name)
        }
      }
    }
    return result
  }
}
