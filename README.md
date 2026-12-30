# Lijaz Bot

A Node.js WhatsApp bot powered by Baileys (`@whiskeysockets/baileys`) with an integrated Web Link & Deploy Panel, Session ID activation, always-on protections, group moderation, media utilities, and **34 organized commands**.

Made by **Muhammad Lijaz**.

## Features

- **Web Link & Deploy Panel:** Built-in panel with live status, uptime, command count, QR Code & Pairing Code linking, Session ID deployment, and live SSE logs (supports `GET` and `HEAD` health checks).
- **Session ID System (`Lijaz!...`):** Sends your Session ID to your WhatsApp inbox with a native **Copy Session ID** button and stays locked until activated.
- **Always-On Anti-Delete:** Automatically recovers deleted text, media, documents, and WhatsApp Status updates (`status@broadcast`) to your inbox.
- **Always-On Anti-ViewOnce (24/7):** Automatically saves incoming view-once photos, videos, and voice notes to your inbox with the `View channel` banner.
- **Anti-Edit Alerts (Optional):** Toggleable via `.antieditmsg` (default off) to forward edited message before/after text to your inbox.
- **Bot Mode (`public` / `private`):** Owner-only `.mode` switch (default `private`) while keeping 24/7 protections active in both modes.
- **Group Protection Suite:** Automated moderation for status mentions, links, stickers, videos, and channel posts with `delete`, `kick`, or `warn` actions, plus customizable welcome messages.
- **Call Blocker:** Auto-rejects incoming WhatsApp calls from blocked numbers or chats via `.call`.
- **Message Scheduler:** Sends delayed or time-based messages automatically via `.schedulemsg`.
- **Smart Auto-Reconnect:** Automatically recovers from temporary WhatsApp disconnects (including code `428`) and retries the `BOT ACTIVE` notice if encryption keys are still syncing.
- **Bot Active Notice:** Sends a styled `BOT ACTIVE` notice with the native **View channel** banner once connected and activated.

## Commands (34 Total)

Default prefix: `.`

### Bot System (5)
- `.menu` *(help, commands)* — Show all commands or a specific category (`.menu <category>`)
- `.ping` *(p)* — Check bot response and latency
- `.uptime` *(up)* — Show current running time
- `.allcmds` *(list, commandlist, cmds)* — List commands, aliases, and descriptions
- `.mode` *(botmode, selfmode)* — Switch bot between `public` and `private` mode (default `private`)

### General (10)
- `.getdp` *(dp, pp, getpp, getpic, avatar, profilepic, gp)* — Get profile picture of a user or group (default `inbox`)
- `.qr` *(qrcode, makeqr, qrgen, texttoqr)* — Generate a QR code PNG from text or a link
- `.sendvc` *(svc, sendvoice, sendvn, svn, vc)* — Send audio or video as a WhatsApp voice note
- `.simage` *(toimg, stickertoimg, sticker2img, s2i, toimage)* — Convert a sticker to image (PNG) or video (MP4)
- `.status` *(save, savestatus, downloadstatus, st)* — Save a replied WhatsApp status (photo, video, audio, or text)
- `.sticker` *(s, stiker, stc, makesticker)* — Convert an image, GIF, or short video to a sticker
- `.viewonce` *(vv, revealvo)* — Reveal a replied view-once photo, video, or audio directly in chat
- `.call` *(callblock, blockcall, unblockcall)* — Auto-decline incoming calls from a number or chat (`block`, `unblock`, `list`)
- `.antieditmsg` *(antiedit, aem)* — Toggle edited message alerts to your inbox (default `off`)
- `.schedulemsg` *(schedule, smsg, later)* — Schedule a message to be sent later (relative duration or `HH:MM`)

### Group (8)
- `.groupinfo` *(ginfo, gdetails, groupdetails, groupstats, chatinfo)* — Show group information and admins
- `.antistatusmention` *(antistatus, asm)* — Block group status mentions (`delete` / `kick` / `warn`)
- `.antilink` *(al)* — Block links in group (`delete` / `kick` / `warn`)
- `.antisticker` *(as)* — Block stickers in group (`delete` / `kick` / `warn`)
- `.antivideo` *(av)* — Block videos in group (`delete` / `kick` / `warn`)
- `.antichannel` *(antichannelspost, antichannelpost, acp)* — Block channel posts (`delete` / `kick` / `warn`)
- `.resetwarn` *(clearwarn, rw)* — Reset warnings for a group member or all members
- `.setwelcome` *(welcome)* — Set or toggle custom welcome message for a group (`{user}`, `{group}`)

### Utility (5)
- `.tomp3` *(mp4tomp3, mp42mp3, mp3, toaudio, convertmp3)* — Convert MP4 / video to MP3 audio
- `.mutevideo` *(mutevid, removeaudio, noaudio)* — Remove audio from a video and return a silent MP4
- `.extractaudio` *(vid2vc, videotovoice, extaudio)* — Convert a video into a WhatsApp voice note (PTT)
- `.img2pdf` *(topdf, imagetopdf)* — Convert photo(s) to a PDF document (single reply or `add` / `make` / `clear`)
- `.jid` *(channeljid, cjid, getjid)* — Get the JID of a WhatsApp channel or chat

### Media (5)
- `.facebook` *(fb, fbdl, facebookdl)* — Download Facebook HD videos and photos
- `.instagram` *(ig, insta, igdl, reels)* — Download Instagram reels, videos, and photos
- `.tiktok` *(tt, ttdl, tiktokdl)* — Download HD TikTok videos and photo slideshows without watermark
- `.pinterest` *(pin, pindl, pinterestdl)* — Download images or videos from Pinterest
- `.youtube` *(yt, ytdl, ytmp4)* — Download YouTube videos (link or search query)

### About (1)
- `.about` *(abt)* — Owner contact card and developer information

## Contact

For inquiries, support, or feedback: **mgoharx@gmail.com**
