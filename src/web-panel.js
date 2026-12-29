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
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
  <title>${name} — Link & Deploy Panel</title>
  <style>
    :root {
      --bg1: #070b14;
      --bg2: #0f172a;
      --card: rgba(15, 23, 42, 0.72);
      --border: rgba(148, 163, 184, 0.16);
      --text: #f8fafc;
      --muted: #94a3b8;
      --accent: #2dd4bf;
      --accent-dark: #0f766e;
      --danger: #f87171;
      --ok: #4ade80;
    }
    * { box-sizing: border-box; }
    body, html {
      margin: 0;
      padding: 16px;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at 15% 15%, rgba(45,212,191,0.14), transparent 40%),
                  radial-gradient(circle at 85% 85%, rgba(56,189,248,0.12), transparent 40%),
                  linear-gradient(145deg, var(--bg1), var(--bg2));
      color: var(--text);
      display: grid;
      place-items: center;
    }
    .panel {
      width: 100%;
      max-width: 430px;
      padding: 28px 24px 24px;
      background: var(--card);
      backdrop-filter: blur(24px);
      -webkit-backdrop-filter: blur(24px);
      border: 1px solid var(--border);
      border-radius: 24px;
      box-shadow: 0 24px 60px rgba(0,0,0,0.55);
    }
    .top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 6px;
    }
    .brand {
      font-size: 11px;
      letter-spacing: 2px;
      font-weight: 700;
      color: var(--accent);
      text-transform: uppercase;
    }
    .badge {
      font-size: 12px;
      font-weight: 600;
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(148,163,184,0.12);
      color: var(--muted);
      border: 1px solid var(--border);
    }
    .badge.ok { color: var(--ok); border-color: rgba(74,222,128,0.3); background: rgba(74,222,128,0.1); }
    .badge.wait { color: #fbbf24; border-color: rgba(251,191,36,0.3); background: rgba(251,191,36,0.1); }
    h1 { margin: 4px 0 6px; font-size: 26px; letter-spacing: 0.3px; }
    .sub { margin: 0 0 18px; color: var(--muted); font-size: 13px; line-height: 1.45; }
    .stats {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
      margin-bottom: 20px;
    }
    .stat {
      padding: 10px 8px;
      border-radius: 14px;
      background: rgba(2,6,23,0.45);
      border: 1px solid var(--border);
      text-align: center;
    }
    .stat small { display: block; color: var(--muted); font-size: 11px; }
    .stat strong { font-size: 14px; color: var(--text); }
    .tabs {
      position: relative;
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      background: rgba(2,6,23,0.6);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 4px;
      margin-bottom: 18px;
    }
    .tab-pill {
      position: absolute;
      top: 4px;
      left: 4px;
      width: calc(33.333% - 2.66px);
      height: calc(100% - 8px);
      border-radius: 10px;
      background: rgba(45,212,191,0.18);
      border: 1px solid rgba(45,212,191,0.35);
      transition: transform 0.28s cubic-bezier(0.25, 0.8, 0.25, 1);
      pointer-events: none;
    }
    .tab-btn {
      position: relative;
      z-index: 1;
      border: 0;
      background: transparent;
      color: var(--muted);
      font-size: 13px;
      font-weight: 600;
      padding: 10px 6px;
      cursor: pointer;
      transition: color 0.2s ease;
    }
    .tab-btn.active { color: var(--text); }
    .section { display: none; }
    .section.active { display: block; animation: fadeUp 0.22s ease; }
    @keyframes fadeUp {
      from { opacity: 0; transform: translateY(6px); }
      to { opacity: 1; transform: translateY(0); }
    }
    input, textarea {
      width: 100%;
      padding: 13px 14px;
      border-radius: 12px;
      border: 1px solid var(--border);
      background: rgba(2,6,23,0.55);
      color: var(--text);
      font-size: 14px;
      outline: none;
      margin-bottom: 12px;
      text-align: center;
    }
    textarea { resize: vertical; min-height: 76px; font-family: monospace; font-size: 12px; text-align: left; }
    input:focus, textarea:focus { border-color: rgba(45,212,191,0.55); }
    .btn {
      width: 100%;
      padding: 13px;
      border: 0;
      border-radius: 12px;
      background: linear-gradient(135deg, var(--accent), #38bdf8);
      color: #04111a;
      font-weight: 700;
      font-size: 14px;
      cursor: pointer;
      transition: transform 0.15s ease, opacity 0.15s ease;
    }
    .btn:hover { opacity: 0.94; }
    .btn:active { transform: scale(0.99); }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-ghost {
      margin-top: 10px;
      padding: 9px 14px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: rgba(255,255,255,0.06);
      color: var(--text);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .result { margin-top: 16px; text-align: center; font-size: 13px; line-height: 1.5; }
    .code-box {
      display: inline-block;
      padding: 14px 18px;
      border-radius: 14px;
      background: rgba(2,6,23,0.7);
      border: 1px solid rgba(45,212,191,0.35);
      font-size: 28px;
      font-weight: 800;
      letter-spacing: 5px;
      color: #fff;
      font-family: ui-monospace, monospace;
    }
    .qr-img {
      width: 220px;
      height: 220px;
      border-radius: 16px;
      background: #fff;
      padding: 10px;
      margin: 0 auto 10px;
      display: block;
    }
    .hint { color: var(--muted); font-size: 12px; margin-top: 10px; }
    .err { color: var(--danger); font-weight: 600; }
    .ok { color: var(--ok); font-weight: 600; }
    .logs-wrap { margin-top: 18px; border-top: 1px solid var(--border); padding-top: 12px; }
    .logs-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
    .logs-head span { font-size: 11px; color: var(--muted); letter-spacing: 1.2px; text-transform: uppercase; font-weight: 700; }
    #logs {
      height: 130px;
      overflow-y: auto;
      padding: 10px;
      border-radius: 12px;
      background: rgba(2,6,23,0.72);
      border: 1px solid var(--border);
      font-family: ui-monospace, monospace;
      font-size: 11.5px;
      color: #86efac;
      white-space: pre-wrap;
      line-height: 1.45;
      text-align: left;
    }
    .note {
      margin-top: 10px;
      padding: 9px 11px;
      border-radius: 10px;
      font-size: 11.5px;
      color: #cbd5e1;
      background: rgba(255,255,255,0.04);
      border: 1px solid var(--border);
      text-align: left;
    }
  </style>
</head>
<body>
  <main class="panel">
    <div class="top">
      <div class="brand">WhatsApp Panel</div>
      <div id="status-badge" class="badge wait">Checking...</div>
    </div>
    <h1>${name}</h1>
    <p class="sub">Link with Phone Code or QR Code to get your Session ID, then paste it in Deploy to activate the bot.</p>

    <div class="stats">
      <div class="stat"><small>Activation</small><strong id="stat-active">—</strong></div>
      <div class="stat"><small>Uptime</small><strong id="stat-uptime">0 min</strong></div>
      <div class="stat"><small>Commands</small><strong id="stat-cmds">${count}</strong></div>
    </div>

    <div class="tabs">
      <div id="tab-pill" class="tab-pill"></div>
      <button class="tab-btn active" onclick="switchTab('phone', 0)">Phone</button>
      <button class="tab-btn" onclick="switchTab('qr', 1)">QR Code</button>
      <button class="tab-btn" onclick="switchTab('deploy', 2)">Deploy</button>
    </div>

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

    <div class="logs-wrap">
      <div class="logs-head">
        <span>Live Logs</span>
        <button class="btn-ghost" style="margin:0;padding:4px 9px" onclick="document.getElementById('logs').textContent=''">Clear</button>
      </div>
      <div id="logs">Waiting for events...</div>
    </div>
  </main>

  <script>
    const tabs = ['phone', 'qr', 'deploy'];
    function switchTab(name, idx) {
      document.getElementById('tab-pill').style.transform = 'translateX(' + (idx * 100) + '%)';
      document.querySelectorAll('.tab-btn').forEach((b, i) => b.classList.toggle('active', i === idx));
      tabs.forEach(t => document.getElementById('sec-' + t).classList.toggle('active', t === name));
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
        document.getElementById('stat-active').textContent = s.activated ? 'Active' : 'Locked';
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
