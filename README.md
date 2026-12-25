# Lijaz Bot

A WhatsApp command bot with a premium chat layout, a command menu, and media-file handling.

## Run on Windows

Install Node.js 22 or newer, then double-click `start-local.cmd` in this folder. The launcher installs missing dependencies. Scan the QR code using WhatsApp → Linked devices → Link a device when prompted.

For phone-number pairing, run `start-pair.cmd` and enter the number with its country code. The bot tries the saved session first. Keep the terminal running while the bot is active. The local status page is at http://localhost:3000.

To run from a terminal:

```powershell
npm.cmd ci
npm.cmd start
```

## Commands

- Bot System — `.menu` (`.help`, `.commands`), `.ping` (`.p`), `.uptime` (`.up`), `.allcmds` (`.list`, `.commandlist`, `.cmds`).
- About — `.about` (`.abt`) sends the owner contact card followed by bot details.
- Media — `.facebook` (`.fb`, `.fbdl`, `.facebookdl`), `.instagram` (`.ig`, `.insta`, `.igdl`, `.reels`), `.pinterest` (`.pin`, `.pindl`, `.pinterestdl`), `.tiktok` (`.tt`, `.ttdl`, `.tiktokdl`), `.youtube` (`.yt`, `.ytv`, `.ytmp4`, `.ytvid`, `.video`), and `.audio` (`.mp3`).

Use `.facebook <Facebook video URL>` or `.fb <Facebook video URL>` to receive a public video-only file as a WhatsApp document. The bot requests the best available video-only stream without audio. Private posts, videos without a separate video stream, and files over 48 MB may be unavailable. The download component is installed with the project dependencies. On Linux it requires Python 3.11 or newer.

For uploaded media, reply to a WhatsApp photo or video with a platform command to receive the file as a document. `.audio` accepts an uploaded audio file or extracts the audio track of an uploaded video. The limit is 48 MB. Send the original as a document to avoid WhatsApp's usual media compression.

Other platform links are not automatically downloaded. External music downloads are not supported.

## Settings

Edit `config.json` to change the bot name, owner, prefix, channel, or debug output. Restart after editing. The channel URL is used to look up the native View Channel metadata and is not printed in chat. Button display depends on WhatsApp.

Saved sessions are checked in the project folder and, on Windows, in `%LOCALAPPDATA%\LijazBot\session`. Set `SESSION_PATH` to use a different folder. Keep session files private.

## Render

Connect the repository to Render as a Blueprint using `render.yaml`. The configuration uses a paid web instance and persistent disk. Set `PAIRING_NUMBER` in the service environment for initial linking. Enter the pairing code in WhatsApp → Linked devices → Link a device → Link with phone number. Remove the variable after connecting.

The service exposes `/healthz` and a status page. Do not upload `session/` or `node_modules/` to the repository.

## Development

Run `npm.cmd test` for the automated tests. Commands live in `src/commands.js`. Text replies passed through `reply` use the shared chat style.

This bot uses the unofficial Baileys WhatsApp Web integration. Account restrictions are possible. Avoid unsolicited messages and bulk messaging. For business automation, consider the official WhatsApp Business Platform.
