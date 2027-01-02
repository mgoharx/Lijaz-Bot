import { createServer } from 'node:http'
import { generateQrPng } from './general-tools.js'

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[ch])
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > maxBytes) {
        reject(new Error('Request payload too large.'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim()
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        reject(new Error('Invalid JSON payload.'))
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  })
  res.end(JSON.stringify(data))
}

export function renderPanelHtml({ botName, commandCount }) {
  const name = escapeHtml(botName || 'Lijaz Bot')
  const count = Number(commandCount) || 0
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="theme-color" content="#060709">
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
  <title>${name} — Link & Deploy Panel</title>
  <style>
    :root {
      --bg-a: #060709;
      --bg-b: #101318;
      --bg-c: #191d24;
      --text: #f7f9fc;
      --muted: rgba(232, 236, 244, 0.62);
      --muted-strong: rgba(246, 248, 252, 0.90);
      --glass-border: rgba(255, 255, 255, 0.20);
      --glass-border-soft: rgba(255, 255, 255, 0.12);
      --ok: #5ef29b;
      --wait: #ffd36e;
      --danger: #ff7b8a;
    }

    * {
      box-sizing: border-box;
      -webkit-tap-highlight-color: transparent;
      scrollbar-width: thin;
      scrollbar-color: rgba(255, 255, 255, 0.20) transparent;
    }

    *::-webkit-scrollbar { width: 5px; height: 5px; }
    *::-webkit-scrollbar-track { background: transparent; }
    *::-webkit-scrollbar-thumb {
      background: rgba(255, 255, 255, 0.20);
      border-radius: 999px;
    }
    *::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.34); }
    *::-webkit-scrollbar-button,
    *::-webkit-scrollbar-corner,
    *::-webkit-resizer { display: none; background: transparent; }

    /* Seamless fixed dark layer + dark color-scheme ? zero mobile overscroll white glitch */
    html {
      margin: 0;
      padding: 0;
      min-height: 100%;
      color-scheme: dark;
      background-color: #060709;
      overscroll-behavior-y: none;
    }

    body {
      margin: 0;
      padding: 24px 16px;
      min-height: 100dvh;
      background: transparent;
      overscroll-behavior-y: none;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
      color: var(--text);
      display: grid;
      place-items: center;
      overflow-x: hidden;
    }

    .ambient {
      position: fixed;
      inset: 0;
      pointer-events: none;
      overflow: hidden;
      z-index: 0;
      background:
        radial-gradient(circle at 20% 16%, rgba(255, 255, 255, 0.10), transparent 44%),
        radial-gradient(circle at 82% 84%, rgba(210, 220, 235, 0.08), transparent 46%),
        linear-gradient(155deg, var(--bg-a) 0%, var(--bg-b) 52%, var(--bg-c) 100%);
    }

    .orb {
      position: absolute;
      border-radius: 50%;
    }

    .orb-1 {
      width: 520px;
      height: 520px;
      top: -150px;
      left: -90px;
      background: radial-gradient(circle, rgba(255, 255, 255, 0.16) 0%, rgba(190, 200, 218, 0.06) 42%, transparent 70%);
    }

    .orb-2 {
      width: 540px;
      height: 540px;
      bottom: -170px;
      right: -110px;
      background: radial-gradient(circle, rgba(225, 232, 245, 0.14) 0%, rgba(145, 158, 178, 0.05) 44%, transparent 70%);
    }

    .orb-3 {
      width: 340px;
      height: 340px;
      top: 48%;
      left: 52%;
      background: radial-gradient(circle, rgba(255, 255, 255, 0.10) 0%, transparent 70%);
    }

    @keyframes panelEnter {
      from { opacity: 0; transform: translate3d(0, 18px, 0) scale(0.985); }
      to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
    }

    .panel {
      position: relative;
      z-index: 1;
      width: 100%;
      max-width: 438px;
      padding: 28px 24px 24px;
      border-radius: 30px;
      background: linear-gradient(158deg, rgba(255, 255, 255, 0.11) 0%, rgba(255, 255, 255, 0.03) 48%, rgba(255, 255, 255, 0.07) 100%);
      backdrop-filter: blur(12px) saturate(125%);
      -webkit-backdrop-filter: blur(12px) saturate(125%);
      border: 1px solid var(--glass-border);
      box-shadow:
        inset 0 1.5px 0 rgba(255, 255, 255, 0.48),
        inset 0 -1px 0 rgba(255, 255, 255, 0.14),
        inset 1px 0 0 rgba(255, 255, 255, 0.20),
        inset -1px 0 0 rgba(255, 255, 255, 0.10);
      animation: panelEnter 0.52s cubic-bezier(0.16, 1, 0.3, 1) both;
      contain: layout style;
    }

    .top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 10px;
    }

    .brand {
      font-size: 10.5px;
      letter-spacing: 2.2px;
      font-weight: 700;
      color: var(--muted-strong);
      text-transform: uppercase;
      padding: 5px 12px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.07);
      border: 1px solid rgba(255, 255, 255, 0.18);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.30);
    }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 11.5px;
      font-weight: 600;
      padding: 5px 12px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.07);
      color: var(--muted-strong);
      border: 1px solid rgba(255, 255, 255, 0.18);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.30);
      transition: background 0.3s ease, border-color 0.3s ease, color 0.3s ease;
    }

    .badge::before {
      content: "";
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--wait);
      box-shadow: 0 0 8px var(--wait);
      animation: dotPulse 1.8s ease-in-out infinite;
    }

    .badge.ok {
      color: #e9fff2;
      border-color: rgba(94, 242, 155, 0.34);
      background: rgba(94, 242, 155, 0.09);
    }
    .badge.ok::before { background: var(--ok); box-shadow: 0 0 8px var(--ok); }

    @keyframes dotPulse {
      0%, 100% { transform: scale(1); opacity: 1; }
      50% { transform: scale(0.76); opacity: 0.52; }
    }

    h1 {
      margin: 6px 0 6px;
      font-size: 30px;
      font-weight: 700;
      letter-spacing: -0.45px;
      background: linear-gradient(180deg, #ffffff 0%, rgba(220, 226, 236, 0.85) 100%);
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
    }

    .sub {
      margin: 0 0 20px;
      color: var(--muted);
      font-size: 13px;
      line-height: 1.5;
    }

    .stats {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 9px;
      margin-bottom: 20px;
    }

    .stat {
      padding: 12px 8px;
      border-radius: 18px;
      background: linear-gradient(160deg, rgba(255, 255, 255, 0.085) 0%, rgba(255, 255, 255, 0.025) 100%);
      border: 1px solid var(--glass-border-soft);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28);
      text-align: center;
      transition: transform 0.26s cubic-bezier(0.16, 1, 0.3, 1), border-color 0.26s ease, background 0.26s ease;
    }

    .stat:hover {
      transform: translate3d(0, -2px, 0);
      border-color: rgba(255, 255, 255, 0.28);
      background: linear-gradient(160deg, rgba(255, 255, 255, 0.13) 0%, rgba(255, 255, 255, 0.04) 100%);
    }

    .stat small { display: block; color: var(--muted); font-size: 10.5px; letter-spacing: 0.4px; margin-bottom: 3px; }
    .stat strong { font-size: 14.5px; font-weight: 600; color: #fff; }

    .tabs {
      position: relative;
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      padding: 4px;
      border-radius: 999px;
      background: rgba(0, 0, 0, 0.28);
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: inset 0 1px 5px rgba(0, 0, 0, 0.35);
      margin-bottom: 18px;
    }

    .tab-pill {
      position: absolute;
      top: 4px;
      left: 4px;
      width: calc(33.333% - 2.66px);
      height: calc(100% - 8px);
      border-radius: 999px;
      background: linear-gradient(160deg, rgba(255, 255, 255, 0.28) 0%, rgba(255, 255, 255, 0.10) 55%, rgba(255, 255, 255, 0.16) 100%);
      border: 1px solid rgba(255, 255, 255, 0.42);
      box-shadow:
        inset 0 1.5px 0 rgba(255, 255, 255, 0.65),
        inset 0 -1px 0 rgba(255, 255, 255, 0.16);
      transition: transform 0.44s cubic-bezier(0.32, 1.15, 0.36, 1), opacity 0.25s ease;
      will-change: transform;
      pointer-events: none;
    }

    .tab-btn {
      position: relative;
      z-index: 1;
      border: 0;
      background: transparent;
      color: var(--muted);
      font-size: 12.5px;
      font-weight: 600;
      padding: 10px 6px;
      border-radius: 999px;
      cursor: pointer;
      transition: color 0.25s ease;
    }
    .tab-btn:hover { color: rgba(255, 255, 255, 0.90); }
    .tab-btn.active { color: #fff; }

    .tab-stage {
      position: relative;
      overflow: hidden;
      contain: layout style;
      transition: height 0.38s cubic-bezier(0.22, 1, 0.36, 1);
    }

    .section {
      display: flow-root;
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      padding: 2px 0;
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transform: translate3d(0, 8px, 0);
      transition:
        opacity 0.22s cubic-bezier(0.22, 1, 0.36, 1),
        transform 0.32s cubic-bezier(0.22, 1, 0.36, 1),
        visibility 0s linear 0.22s;
    }

    .section.active {
      position: relative;
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transform: translate3d(0, 0, 0) scale(1);
      transition:
        opacity 0.34s cubic-bezier(0.22, 1, 0.36, 1) 0.04s,
        transform 0.42s cubic-bezier(0.22, 1, 0.36, 1) 0.04s,
        visibility 0s linear 0s;
    }

    input, textarea {
      width: 100%;
      padding: 13px 16px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(255, 255, 255, 0.05);
      color: #fff;
      font-size: 13.5px;
      outline: none;
      margin-bottom: 12px;
      text-align: center;
      box-shadow: inset 0 1px 4px rgba(0, 0, 0, 0.26);
      transition: border-color 0.24s ease, background 0.24s ease, box-shadow 0.24s ease;
    }

    textarea {
      border-radius: 20px;
      resize: none;
      min-height: 82px;
      max-height: 150px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      text-align: left;
      overscroll-behavior: contain;
    }

    input::placeholder, textarea::placeholder { color: rgba(235, 240, 248, 0.42); }
    input:focus, textarea:focus {
      border-color: rgba(255, 255, 255, 0.48);
      background: rgba(255, 255, 255, 0.085);
      box-shadow: inset 0 1px 4px rgba(0, 0, 0, 0.18), 0 0 0 3px rgba(255, 255, 255, 0.09);
    }

    .btn {
      position: relative;
      overflow: hidden;
      width: 100%;
      padding: 13.5px 20px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.78);
      background: linear-gradient(160deg, rgba(255, 255, 255, 0.86) 0%, rgba(226, 234, 245, 0.62) 48%, rgba(244, 248, 255, 0.76) 100%);
      color: #0b0e14;
      font-weight: 700;
      font-size: 13.5px;
      letter-spacing: 0.2px;
      text-shadow: 0 1px 0 rgba(255, 255, 255, 0.45);
      cursor: pointer;
      box-shadow:
        inset 0 1.5px 0 rgba(255, 255, 255, 0.98),
        inset 0 -1.5px 0 rgba(15, 23, 42, 0.16),
        inset 1px 0 0 rgba(255, 255, 255, 0.65),
        inset -1px 0 0 rgba(255, 255, 255, 0.45);
      transition:
        background 0.28s ease,
        border-color 0.28s ease,
        box-shadow 0.28s ease,
        opacity 0.2s ease;
      -webkit-tap-highlight-color: transparent;
    }

    .btn::before {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: inherit;
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.55) 0%, rgba(255, 255, 255, 0.12) 42%, transparent 56%);
      pointer-events: none;
    }

    .btn::after {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: inherit;
      background: radial-gradient(
        130px circle at var(--mx, 50%) var(--my, 50%),
        rgba(255, 255, 255, 0.92) 0%,
        rgba(255, 255, 255, 0.35) 38%,
        transparent 72%
      );
      opacity: 0;
      transition: opacity 0.26s ease;
      pointer-events: none;
    }

    @media (hover: hover) and (pointer: fine) {
      .btn:hover {
        background: linear-gradient(160deg, rgba(255, 255, 255, 0.94) 0%, rgba(235, 241, 250, 0.74) 48%, rgba(250, 252, 255, 0.86) 100%);
        border-color: rgba(255, 255, 255, 0.96);
        box-shadow:
          inset 0 1.5px 0 #ffffff,
          inset 0 -1.5px 0 rgba(15, 23, 42, 0.18),
          inset 1px 0 0 rgba(255, 255, 255, 0.80),
          inset -1px 0 0 rgba(255, 255, 255, 0.62);
      }
      .btn:hover::after { opacity: 1; }
    }

    .btn.touch-shine {
      background: linear-gradient(160deg, rgba(255, 255, 255, 0.94) 0%, rgba(235, 241, 250, 0.74) 48%, rgba(250, 252, 255, 0.86) 100%);
      border-color: rgba(255, 255, 255, 0.96);
      box-shadow:
        inset 0 1.5px 0 #ffffff,
        inset 0 -1.5px 0 rgba(15, 23, 42, 0.18),
        inset 1px 0 0 rgba(255, 255, 255, 0.80),
        inset -1px 0 0 rgba(255, 255, 255, 0.62);
    }
    .btn.touch-shine::after { opacity: 1; }
    .btn:active {
      background: linear-gradient(160deg, rgba(226, 232, 242, 0.80) 0%, rgba(208, 216, 228, 0.64) 100%);
      border-color: rgba(255, 255, 255, 0.72);
    }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }

    .btn-ghost {
      margin-top: 10px;
      padding: 7px 14px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.20);
      background: rgba(255, 255, 255, 0.06);
      color: var(--text);
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.24);
      transition: background 0.22s ease, border-color 0.22s ease, transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
    }
    .btn-ghost:hover { background: rgba(255, 255, 255, 0.14); border-color: rgba(255, 255, 255, 0.38); transform: translate3d(0, -1px, 0); }

    .result { margin-top: 14px; text-align: center; font-size: 13px; line-height: 1.5; }
    .code-box {
      display: inline-block;
      padding: 14px 24px;
      border-radius: 20px;
      background: linear-gradient(155deg, rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0.05) 100%);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border: 1px solid rgba(255, 255, 255, 0.34);
      box-shadow: inset 0 1.5px 0 rgba(255, 255, 255, 0.52), inset 0 -1px 0 rgba(255, 255, 255, 0.14);
      font-size: 26px;
      font-weight: 800;
      letter-spacing: 5px;
      color: #fff;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      cursor: pointer;
      user-select: all;
      transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.25s ease, background 0.25s ease;
    }
    .code-box:hover {
      transform: translate3d(0, -1px, 0);
      border-color: rgba(255, 255, 255, 0.58);
      background: linear-gradient(155deg, rgba(255, 255, 255, 0.22) 0%, rgba(255, 255, 255, 0.08) 100%);
    }
    .code-box:active { transform: scale(0.965); }
    .code-box.copied {
      border-color: rgba(94, 242, 155, 0.55);
      background: rgba(94, 242, 155, 0.12);
    }
    .copy-hint {
      font-size: 11px;
      color: var(--muted);
      margin-top: 7px;
      min-height: 16px;
      transition: color 0.2s ease;
    }
    .qr-img {
      width: 210px;
      height: 210px;
      border-radius: 20px;
      background: #fff;
      padding: 10px;
      margin: 0 auto 10px;
      display: block;
    }
    .hint { color: var(--muted); font-size: 12px; margin-top: 10px; }
    .err { color: var(--danger); font-weight: 600; }
    .ok { color: var(--ok); font-weight: 600; }

    .logs-wrap { margin-top: 20px; border-top: 1px solid rgba(255, 255, 255, 0.12); padding-top: 14px; }
    .logs-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
    .logs-head span { font-size: 10.5px; color: var(--muted); letter-spacing: 1.6px; text-transform: uppercase; font-weight: 700; }
    #logs {
      height: 126px;
      overflow-y: auto;
      padding: 11px 13px;
      border-radius: 18px;
      background: rgba(0, 0, 0, 0.30);
      border: 1px solid rgba(255, 255, 255, 0.12);
      box-shadow: inset 0 1px 6px rgba(0, 0, 0, 0.32);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11.5px;
      color: rgba(235, 240, 248, 0.84);
      white-space: pre-wrap;
      line-height: 1.5;
      text-align: left;
    }
    #logs::-webkit-scrollbar { width: 5px; }
    #logs::-webkit-scrollbar-track { background: transparent; }
    #logs::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.18); border-radius: 999px; }

    .note {
      margin-top: 12px;
      padding: 10px 14px;
      border-radius: 16px;
      font-size: 11.5px;
      color: rgba(240, 244, 250, 0.78);
      background: rgba(255, 255, 255, 0.045);
      border: 1px solid rgba(255, 255, 255, 0.12);
      text-align: left;
      line-height: 1.45;
    }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.01ms !important;
      }
    }
  </style>
</head>
<body>
  <div class="ambient" aria-hidden="true">
    <div class="orb orb-1"></div>
    <div class="orb orb-2"></div>
    <div class="orb orb-3"></div>
  </div>
  <main class="panel">
    <div class="top">
      <div class="brand">WhatsApp Panel</div>
      <div id="status-badge" class="badge wait">Checking...</div>
    </div>
    <h1>${name}</h1>
    <p class="sub">Link with Phone Code or QR Code to get your Session ID, then paste it in Deploy to activate the bot.</p>

    <div class="stats">
      <div class="stat"><small>Activation</small><strong id="stat-active">?</strong></div>
      <div class="stat"><small>Uptime</small><strong id="stat-uptime">0 min</strong></div>
      <div class="stat"><small>Commands</small><strong id="stat-cmds">${count}</strong></div>
    </div>

    <div class="tabs">
      <div id="tab-pill" class="tab-pill"></div>
      <button class="tab-btn active" onclick="switchTab('phone', 0)">Phone</button>
      <button class="tab-btn" onclick="switchTab('qr', 1)">QR Code</button>
      <button class="tab-btn" onclick="switchTab('deploy', 2)">Deploy</button>
    </div>

    <div id="tab-stage" class="tab-stage">
      <section id="sec-phone" class="section active">
        <input id="phone-input" type="tel" placeholder="e.g. 923001234567 (with country code)">
        <button id="btn-pair" class="btn" onclick="requestPair()">Generate Pairing Code</button>
        <div id="pair-result" class="result"></div>
        <div class="note">Tip: For <b>.viewonce</b> media support, use the <b>QR Code</b> tab (Android link mode).</div>
      </section>

      <section id="sec-qr" class="section">
        <button id="btn-qr" class="btn" onclick="requestQr()">Generate QR Code</button>
        <div id="qr-result" class="result"></div>
      </section>

      <section id="sec-deploy" class="section">
        <textarea id="session-input" placeholder="Paste your Session ID (Lijaz!...)"></textarea>
        <button id="btn-deploy" class="btn" onclick="deploySession()">Activate & Start Bot</button>
        <div id="deploy-result" class="result"></div>
      </section>
    </div>

    <div class="logs-wrap">
      <div class="logs-head">
        <span>Live Logs</span>
        <button class="btn-ghost" style="margin:0;padding:4px 11px" onclick="document.getElementById('logs').textContent=''">Clear</button>
      </div>
      <div id="logs">Waiting for events...</div>
    </div>
  </main>

  <script>
    const tabs = ['phone', 'qr', 'deploy'];
    const stage = document.getElementById('tab-stage');
    function syncStageHeight(instant) {
      if (!stage) return;
      const active = document.querySelector('.section.active');
      if (!active) return;
      const h = Math.ceil(active.getBoundingClientRect().height);
      if (instant) {
        const prev = stage.style.transition;
        stage.style.transition = 'none';
        stage.style.height = h + 'px';
        void stage.offsetHeight;
        stage.style.transition = prev;
      } else {
        stage.style.height = h + 'px';
      }
    }
    function switchTab(name, idx) {
      document.getElementById('tab-pill').style.transform = 'translate3d(' + (idx * 100) + '%, 0, 0)';
      document.querySelectorAll('.tab-btn').forEach((b, i) => b.classList.toggle('active', i === idx));
      tabs.forEach(t => document.getElementById('sec-' + t).classList.toggle('active', t === name));
      syncStageHeight(false);
    }
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(() => syncStageHeight(false));
      tabs.forEach(t => {
        const el = document.getElementById('sec-' + t);
        if (el) ro.observe(el);
      });
    }
    window.addEventListener('resize', () => syncStageHeight(true));
    syncStageHeight(true);

    document.querySelectorAll('.btn').forEach(btn => {
      const setSpot = e => {
        const r = btn.getBoundingClientRect();
        btn.style.setProperty('--mx', (e.clientX - r.left) + 'px');
        btn.style.setProperty('--my', (e.clientY - r.top) + 'px');
      };
      btn.addEventListener('pointerdown', e => {
        setSpot(e);
        if (e.pointerType !== 'mouse') btn.classList.add('touch-shine');
      });
      btn.addEventListener('pointermove', e => {
        if (e.pointerType === 'mouse' || btn.classList.contains('touch-shine')) setSpot(e);
      });
      const clearShine = () => btn.classList.remove('touch-shine');
      btn.addEventListener('pointerup', clearShine);
      btn.addEventListener('pointercancel', clearShine);
      btn.addEventListener('pointerleave', clearShine);
    });

    async function copyPairCode(text, el) {
      const hint = document.getElementById('copy-hint');
      try {
        await navigator.clipboard.writeText(text);
        el.classList.add('copied');
        if (hint) { hint.textContent = 'Copied to clipboard!'; hint.style.color = '#e9fff2'; }
        setTimeout(() => {
          el.classList.remove('copied');
          if (hint) { hint.textContent = 'Click the code to copy'; hint.style.color = ''; }
        }, 1600);
      } catch {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }

    async function copyText(text, btn) {
      try {
        await navigator.clipboard.writeText(text);
        const old = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => btn.textContent = old, 1600);
      } catch {}
    }

    async function requestPair() {
      const num = document.getElementById('phone-input').value.replace(/\\D/g, '');
      const out = document.getElementById('pair-result');
      const btn = document.getElementById('btn-pair');
      if (!/^\\d{7,15}$/.test(num)) {
        out.innerHTML = '<span class="err">Enter a valid number with country code (7-15 digits).</span>';
        return;
      }
      btn.disabled = true;
      out.innerHTML = 'Requesting pairing code...';
      try {
        const res = await fetch('/api/pair?number=' + encodeURIComponent(num));
        const data = await res.json();
        if (data.code) {
          const safe = String(data.code).replace(/[^A-Za-z0-9-]/g, '');
          out.innerHTML =
            '<div class="code-box">' + safe + '</div><br>' +
            '<button class="btn-ghost" onclick="copyText(\\'' + safe + '\\', this)">Copy Code</button>' +
            '<div class="hint">WhatsApp &gt; Linked Devices &gt; Link with phone number.<br>After linking, your <b>Session ID</b> arrives in your WhatsApp inbox.</div>';
        } else {
          out.innerHTML = '<span class="err">' + (data.error || 'Could not generate pairing code.') + '</span>';
        }
      } catch {
        out.innerHTML = '<span class="err">Connection failed. Please try again.</span>';
      } finally {
        btn.disabled = false;
      }
    }

    async function requestQr() {
      const out = document.getElementById('qr-result');
      const btn = document.getElementById('btn-qr');
      btn.disabled = true;
      out.innerHTML = 'Generating QR code...';
      try {
        const res = await fetch('/api/qr');
        const data = await res.json();
        if (data.qrDataUrl) {
          out.innerHTML =
            '<img class="qr-img" src="' + data.qrDataUrl + '" alt="WhatsApp QR Code">' +
            '<div class="hint">WhatsApp &gt; Linked Devices &gt; Link a device.<br>After scanning, your <b>Session ID</b> arrives in your WhatsApp inbox.</div>';
        } else {
          out.innerHTML = '<span class="err">' + (data.error || 'QR code unavailable right now.') + '</span>';
        }
      } catch {
        out.innerHTML = '<span class="err">Failed to load QR code.</span>';
      } finally {
        btn.disabled = false;
      }
    }

    async function deploySession() {
      const sessionId = document.getElementById('session-input').value.trim();
      const out = document.getElementById('deploy-result');
      const btn = document.getElementById('btn-deploy');
      if (!sessionId) {
        out.innerHTML = '<span class="err">Please paste your Session ID (Lijaz!...).</span>';
        return;
      }
      btn.disabled = true;
      out.innerHTML = 'Activating bot...';
      try {
        const res = await fetch('/api/deploy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId })
        });
        const data = await res.json();
        if (data.success) {
          out.innerHTML = '<span class="ok">' + data.message + '</span>';
          refreshStatus();
        } else {
          out.innerHTML = '<span class="err">' + (data.error || 'Activation failed.') + '</span>';
        }
      } catch {
        out.innerHTML = '<span class="err">Server error. Try again.</span>';
      } finally {
        btn.disabled = false;
      }
    }

    async function refreshStatus() {
      try {
        const res = await fetch('/api/status');
        const s = await res.json();
        const badge = document.getElementById('status-badge');
        badge.textContent = s.connected ? 'Connected' : 'Waiting';
        badge.className = 'badge ' + (s.connected ? 'ok' : 'wait');
        document.getElementById('stat-active').textContent = s.activated ? 'Online' : 'Offline';
        document.getElementById('stat-uptime').textContent = s.uptimeMin + ' min';
        document.getElementById('stat-cmds').textContent = s.commands;
      } catch {}
    }

    const logBox = document.getElementById('logs');
    const es = new EventSource('/logs');
    es.onmessage = (e) => {
      if (logBox.textContent === 'Waiting for events...') logBox.textContent = '';
      logBox.textContent += e.data + '\\n';
      logBox.scrollTop = logBox.scrollHeight;
    };

    refreshStatus();
    setInterval(refreshStatus, 5000);
  </script>
</body>
</html>`
}

export function createWebPanelServer({
  port,
  botName,
  getStatus,
  requestPairingCode,
  requestQrCode,
  deploySessionId,
  subscribeLogs
}) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    const pathname = url.pathname

    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/healthz') {
      const s = getStatus()
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end()
        return
      }
      return sendJson(res, 200, { status: s.connected ? 'connected' : 'waiting' })
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/') {
      const s = getStatus()
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(req.method === 'HEAD' ? undefined : renderPanelHtml({ botName, commandCount: s.commands }))
      return
    }

    if (req.method === 'GET' && pathname === '/api/status') {
      return sendJson(res, 200, getStatus())
    }

    if (req.method === 'GET' && pathname === '/logs') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
      })
      res.write(': connected\n\n')
      const unsubscribe = subscribeLogs(line => {
        res.write('data: ' + line.replace(/\r?\n/g, ' ') + '\n\n')
      })
      req.on('close', unsubscribe)
      return
    }

    if (req.method === 'GET' && pathname === '/api/pair') {
      const raw = url.searchParams.get('number') || ''
      const number = raw.replace(/\D/g, '')
      if (!/^\d{7,15}$/.test(number)) {
        return sendJson(res, 400, { error: 'Invalid phone number. Include country code (7-15 digits).' })
      }
      try {
        const code = await requestPairingCode(number)
        return sendJson(res, 200, { code })
      } catch (err) {
        return sendJson(res, 500, { error: err?.message || 'Pairing code unavailable.' })
      }
    }

    if (req.method === 'GET' && pathname === '/api/qr') {
      try {
        const qrString = await requestQrCode()
        const png = await generateQrPng(qrString)
        return sendJson(res, 200, { qrDataUrl: 'data:image/png;base64,' + png.toString('base64') })
      } catch (err) {
        return sendJson(res, 500, { error: err?.message || 'Could not generate QR code.' })
      }
    }

    if (req.method === 'POST' && pathname === '/api/deploy') {
      try {
        const body = await readJsonBody(req)
        const result = await deploySessionId(body?.sessionId || '')
        return sendJson(res, result.success ? 200 : 400, result)
      } catch (err) {
        return sendJson(res, 400, { success: false, error: err?.message || 'Invalid deploy request.' })
      }
    }

    res.writeHead(404).end('Not found')
  })

  server.listen(port, '0.0.0.0', () => console.log('Web panel listening on port ' + port))
  return server
}
