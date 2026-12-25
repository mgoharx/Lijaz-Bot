import sharp from 'sharp'

const xml = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
})[char])

// Compact Royal Luxury (Obsidian + Gold) menu banner.
export async function renderMenu(config, commands) {
  const count = new Set(commands.values()).size
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="380" viewBox="0 0 1100 380">
    <defs>
      <linearGradient id="bg" x2="1" y2="1"><stop stop-color="#14101a"/><stop offset="1" stop-color="#07070c"/></linearGradient>
      <linearGradient id="gold" x2="1" y2="1"><stop stop-color="#fff0ba"/><stop offset=".5" stop-color="#dfb25e"/><stop offset="1" stop-color="#9e712f"/></linearGradient>
    </defs>
    <rect width="1100" height="380" fill="url(#bg)"/>
    <g fill="none" stroke="#d9ae5e" opacity=".14">
      <path d="M690 380 L915 0 M735 380 L960 0 M780 380 L1005 0 M825 380 L1050 0 M870 380 L1095 0" stroke-width="2"/>
      <circle cx="920" cy="190" r="145"/><circle cx="920" cy="190" r="122"/>
    </g>
    <path d="M32 32 H1068 V348 H32 Z" fill="none" stroke="#5e4b2e"/>
    <path d="M32 75 V32 H75 M1025 32 H1068 V75 M32 305 V348 H75 M1025 348 H1068 V305" fill="none" stroke="url(#gold)" stroke-width="3"/>
    <g font-family="Segoe UI, Arial, sans-serif">
      <text x="75" y="92" font-size="17" letter-spacing="4" font-weight="700" fill="#e6c071">✦ ROYAL MENU ✦</text>
      <text x="72" y="187" font-size="72" font-weight="700" fill="#fff6e3">${xml(config.botName)}</text>
      <path d="M75 216 H590" stroke="#6c5634"/>
      <text x="75" y="265" font-size="24" fill="#d9cbb0">Prefix  ${xml(config.prefix)}    ·    ${count} commands</text>
    </g>
    <path d="M842 94 L925 68 L1008 94 V216 Q1008 265 925 307 Q842 265 842 216 Z" fill="#130f18" stroke="url(#gold)" stroke-width="4"/>
    <path d="M858 106 L925 85 L992 106 V214 Q992 254 925 289 Q858 254 858 214 Z" fill="none" stroke="#6c5634"/>
    <path d="M903 121 V230 H960 V215 H920 V121 Z" fill="url(#gold)"/>
  </svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}
