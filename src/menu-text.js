const cleanName = value => String(value || 'Friend').replace(/[\r\n*_~`]/g, '').trim().slice(0, 30) || 'Friend'
const CATEGORY_ORDER = ['Bot System', 'General', 'Utility', 'Media', 'About']
const CATEGORY_ICONS = {
  'Bot System': '🤖',
  General: '🧭',
  Utility: '🔧',
  Media: '🎞️',
  About: 'ℹ️'
}

function sortCategories(groups) {
  return [...groups].sort(([a], [b]) => {
    const ai = CATEGORY_ORDER.indexOf(a)
    const bi = CATEGORY_ORDER.indexOf(b)
    return (ai === -1 ? CATEGORY_ORDER.length : ai) - (bi === -1 ? CATEGORY_ORDER.length : bi)
  })
}

export function formatMenu(config, commands, { name, category } = {}) {
  const groups = new Map()
  for (const command of new Set(commands.values())) {
    if (!groups.has(command.category)) groups.set(command.category, [])
    groups.get(command.category).push(command.name)
  }
  const requested = category?.toLowerCase() === 'bot' ? 'bot system' : category?.toLowerCase()
  const selected = requested ? [...groups].find(([key]) => key.toLowerCase() === requested) : null
  if (category && !selected) {
    return 'Available categories: ' + [...groups.keys()].map(key => key.toLowerCase()).join(', ')
  }
  const bot = cleanName(config.botName)
  const total = new Set(commands.values()).size
  const lines = [
    '❖ ── ✦ *' + bot.toUpperCase() + '* ✦ ── ❖',
    '',
    '👋🏻 *Hello:* ' + cleanName(name),
    '👑 *Owner:* ' + cleanName(config.ownerName),
    '🤖 *Total Commands:* ' + total,
    '✦ *Prefix:* ' + config.prefix + '  ·  Cmds : ' + total,
    '╰━━━━━━━━━━━━━━━━┈⊷'
  ]
  const visible = selected ? [selected] : sortCategories(groups)
  for (const [key, items] of visible) {
    const icon = CATEGORY_ICONS[key] ? CATEGORY_ICONS[key] + ' ' : ''
    lines.push('', '┌──『 *' + icon + key + '* 』')
    for (const item of items) lines.push('│ ⟐ ' + config.prefix + item)
    lines.push('└──────────────┈⊷')
  }
  lines.push('', '> Powered by ' + bot)
  return lines.join('\n')
}

export function formatCommandList(config, commands) {
  const groups = new Map()
  for (const command of new Set(commands.values())) {
    if (!groups.has(command.category)) groups.set(command.category, [])
    groups.get(command.category).push(command)
  }
  const bot = cleanName(config.botName)
  const lines = [
    '❖ ─ ✦ *COMMANDS* ✦ ─ ❖',
    '',
    '🤖 *Bot:* ' + bot,
    '👑 *Developer:* ' + cleanName(config.ownerName),
    '⚡ *Prefix:* [ ' + config.prefix + ' ]',
    '╰━━━━━━━━━━━━━━┈⊷'
  ]
  for (const [category, items] of sortCategories(groups)) {
    const icon = CATEGORY_ICONS[category] ? CATEGORY_ICONS[category] + ' ' : ''
    lines.push('', '┌──『 *' + icon + category + '* 』')
    for (const item of items) {
      const aliasesText = item.aliases?.length ? ' _(' + item.aliases.join(', ') + ')_' : ''
      lines.push('│ ⟐ *' + config.prefix + item.name + '*' + aliasesText)
      lines.push('│   ↳ ' + item.description)
    }
    lines.push('└───────────┈⊷')
  }
  lines.push('', '> Powered by ' + bot)
  return lines.join('\n')
}
