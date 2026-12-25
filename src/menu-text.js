const cleanName = value => String(value || 'Friend').replace(/[\r\n*_~`]/g, '').trim().slice(0, 30) || 'Friend'
const CATEGORY_ORDER = ['Bot System', 'General', 'Utility', 'Media', 'About']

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
  const lines = [
    '❖ ── ✦ *' + bot.toUpperCase() + '* ✦ ── ❖',
    '  ✦ Welcome, ' + cleanName(name),
    '  ✦ Owner : ' + cleanName(config.ownerName),
    '  ✦ Prefix : ' + config.prefix + '  ·  Cmds : ' + new Set(commands.values()).size,
    '╰━━━━━━━━━━┈⊷'
  ]
  const visible = selected ? [selected] : sortCategories(groups)
  for (const [key, items] of visible) {
    lines.push('', '┌─❖ *' + key + '*')
    for (const item of items) lines.push('│ ◈ ' + config.prefix + item)
    lines.push('└───────────')
  }
  lines.push('', 'Use ' + config.prefix + 'menu <category>')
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
    '❖ ── ✦ *' + bot.toUpperCase() + '* ✦ ── ❖',
    '  ✦ Command List',
    '  ✦ Prefix : ' + config.prefix + '  ·  Cmds : ' + new Set(commands.values()).size,
    '╰━━━━━━━━━━┈⊷'
  ]
  for (const [category, items] of sortCategories(groups)) {
    lines.push('', '┌─❖ *' + category + '*')
    for (const item of items) {
      lines.push('│ ◈ *' + config.prefix + item.name + '*')
      if (item.aliases?.length) lines.push('│   Aliases · ' + item.aliases.map(alias => config.prefix + alias).join(', '))
      lines.push('│   ' + item.description)
    }
    lines.push('└───────────')
  }
  return lines.join('\n')
}
