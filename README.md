# Lijaz Bot

A Node.js WhatsApp bot powered by Baileys (`@whiskeysockets/baileys`) with an integrated Web Link & Deploy Panel, Session ID activation, always-on Anti-Delete, and 20 organized commands.

## Features

- **Web Panel (Phone / QR / Deploy):** Built-in glassmorphism panel with live status, uptime, command count, offline PNG QR generation, one-click Pairing Code copy, and live SSE logs.
- **Session ID System (`Lijaz!...`):** Sends your Session ID to your WhatsApp inbox ("You" chat) with a native **Copy Session ID** button. The bot stays locked until activated via the Web Panel **Deploy** tab, pasted in WhatsApp, or set in the `SESSION_ID` environment variable.
- **View-Once Support:** Uses `Browsers.android('13')` for QR Code and Session ID connections so `.viewonce` receives full media payloads on personal WhatsApp accounts. Pairing Code mode uses `Windows/Chrome` to avoid pairing `bad-request` errors.
- **Always-On Anti-Delete:** Recovers deleted text, media, documents, and WhatsApp Status updates (`status@broadcast`) to your inbox automatically.
- **Bot Active Notice:** Sends a styled `BOT ACTIVE` message with the native **View channel** banner once connected and activated.

## Commands (20 Total)

Default prefix: `.`

### Bot System
- `.menu` — Show the menu card or a specific category (`.menu <category>`)
- `.ping` — Check bot latency and status
- `.uptime` — Show current bot uptime
- `.allcmds` — List all commands

### General
- `.getdp` — Fetch a user's profile picture (`.getdp inbox` / `.getdp chat`, default `inbox`)
- `.groupinfo` — Display group metadata and admins
- `.qr` — Generate a QR code PNG
- `.sendvc` — Convert audio/video to a WhatsApp voice note (supports `onetime` and optional number)
- `.simage` — Convert a sticker back to an image
- `.status` — Save/forward WhatsApp Status
- `.sticker` — Convert an image or video to a sticker
- `.viewonce` — Reveal a replied view-once photo, video, or audio (`.viewonce inbox` / `.viewonce chat`, silent `inbox` default)

### Utility
- `.tomp3` — Convert MP4/video to MP3 audio (aliases: `.mp4tomp3`, `.mp3`, `.toaudio`)
- `.jid` — Get the JID of a forwarded channel post, channel link, group, or chat (aliases: `.channeljid`, `.cjid`, `.getjid`)

### Media
- `.facebook` — Download Facebook videos
- `.instagram` — Download Instagram media
- `.tiktok` — Download TikTok media
- `.pinterest` — Download Pinterest media
- `.youtube` — Download YouTube media

### About
- `.about` — Owner contact card and bot information

## Local Setup (Windows)

**Requirements:** Node.js `>=22`

1. Run `npm install` (on Windows without Python 3.11+, set `YOUTUBE_DL_SKIP_PYTHON_CHECK=1` if needed).
2. Double-click `start-local.cmd` and choose an option:
   - `1` — Login with Pairing Code
   - `2` — Login with QR Code (recommended for `.viewonce`)
   - `3` — Activate with Session ID (`Lijaz!...`)

## Deploy on Render.com

1. Push the bot files (without `node_modules/` or `session/`) to a GitHub repository.
2. Create a **Web Service** on Render connected to the repo with:
   - **Runtime:** Node (`22`, detected via `.node-version`)
   - **Build Command:** `YOUTUBE_DL_SKIP_PYTHON_CHECK=1 npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/healthz`
3. Open your Render URL (`https://<your-service>.onrender.com`):
   - Link using the **QR Code** (recommended for `.viewonce`) or **Phone** tab.
   - Copy the `Lijaz!...` Session ID sent to your WhatsApp inbox.
   - Paste it in the **Deploy** tab and click **Activate & Start Bot**.
   - *(Optional)* Set `SESSION_ID` in Render's **Environment** tab so the session auto-restores across restarts.

## Configuration (`config.json`)

```json
{
  "botName": "Lijaz Bot",
  "prefix": ".",
  "ownerName": "Lijaz",
  "ownerPhone": "+923003303465",
  "ownerRole": "Developer",
  "timezone": "Asia/Karachi",
  "welcome": false,
  "debugMessages": false,
  "channel": {
    "name": "",
    "url": "https://whatsapp.com/channel/0029Vb9m3PjLNSa6fQz6Rw0Y",
    "jid": "120363414667296412@newsletter"
  }
}
```

> Make sure `channel.jid` is the full 18-digit `...@newsletter` ID obtained via `.jid` on a forwarded channel post.

## Testing

```bash
node --test
```
