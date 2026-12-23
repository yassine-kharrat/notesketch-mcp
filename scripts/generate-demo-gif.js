#!/usr/bin/env node
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createCanvas, loadImage, GifEncoder } = require('@napi-rs/canvas');

const { createAppServer } = require('../server.js');
const { validateWhiteboard } = require('../lib/layout.js');

const WIDTH = 1920;
const HEIGHT = 1080;

function findBrowserBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge'
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No headless Chromium/Edge binary found. Set CHROME_PATH to record live browser GIFs.');
}

async function withLiveBrowserSession(initialNotes, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notesketch-gif-'));
  const assetsDir = path.join(tmpDir, 'assets');
  const profileDir = path.join(tmpDir, 'browser-profile');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'db.json'), JSON.stringify({ notes: initialNotes }, null, 2));

  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const browserPath = findBrowserBinary();
  const proc = spawn(browserPath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    `--window-size=${WIDTH},${HEIGHT}`,
    baseUrl
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let ws = null;
  try {
    const devToolsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for Chromium DevTools')), 12000);
      const onChunk = (buf) => {
        const match = buf.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      };
      proc.stderr.on('data', onChunk);
      proc.stdout.on('data', onChunk);
    });

    const cdpPort = new URL(devToolsUrl).port;
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    if (!pageTarget) throw new Error('No browser page target found');

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let msgId = 0;
    const cdp = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++msgId;
      const handler = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id === id) {
          ws.removeEventListener('message', handler);
          if (msg.error) reject(new Error(msg.error.message));
          else resolve(msg.result);
        }
      };
      ws.addEventListener('message', handler);
      ws.send(JSON.stringify({ id, method, params }));
    });

    await cdp('Emulation.setDeviceMetricsOverride', {
      width: WIDTH,
      height: HEIGHT,
      deviceScaleFactor: 1,
      mobile: false
    });
    await new Promise((r) => setTimeout(r, 900));

    const evalJs = (expression) => cdp('Runtime.evaluate', { expression, awaitPromise: true });
    const setOverlay = async (spec) => {
      if (!spec) {
        await evalJs(`document.getElementById('demo-mcp-toast')?.remove();`);
        return;
      }
      const payload = JSON.stringify(spec);
      await evalJs(`(() => {
        const spec = ${payload};
        let box = document.getElementById('demo-mcp-toast');
        if (!box) {
          box = document.createElement('div');
          box.id = 'demo-mcp-toast';
          Object.assign(box.style, {
            position: 'fixed',
            left: '16px',
            bottom: '16px',
            width: '540px',
            zIndex: '9999',
            background: '#0f172a',
            color: '#f8fafc',
            borderRadius: '10px',
            padding: '10px 14px',
            boxShadow: '0 10px 28px rgba(15,23,42,0.28)',
            fontFamily: '"Segoe UI", system-ui, sans-serif',
            pointerEvents: 'none'
          });
          document.body.appendChild(box);
        }
        const appToast = document.getElementById('toast');
        if (appToast) appToast.style.display = 'none';
        box.style.border = '2px solid ' + spec.color;
        const linesHtml = (spec.lines || []).map((l) =>
          '<div style="font-family:Consolas,monospace;font-size:12px;line-height:1.45;color:' + (l.color || '#cbd5e1') + ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + l.text + '</div>'
        ).join('');
        box.innerHTML =
          '<div style="display:flex;align-items:center;gap:8px;margin-bottom:5px;">' +
            '<span style="background:' + spec.color + ';color:#fff;font-size:11px;font-weight:700;padding:2px 9px;border-radius:6px;letter-spacing:0.03em;white-space:nowrap;flex-shrink:0;">' + spec.badge + '</span>' +
            '<span style="font-size:13px;font-weight:600;color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + spec.prompt + '</span>' +
          '</div>' +
          linesHtml;
      })()`);
    };

    const captureFrame = async () => {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      return Buffer.from(data, 'base64');
    };

    const putNoteUpdate = async (noteId, patch) => {
      const res = await fetch(`${baseUrl}/api/notes/${noteId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Host: `127.0.0.1:${port}` },
        body: JSON.stringify(patch)
      });
      if (!res.ok) throw new Error(`PUT note failed: ${res.status}`);
    };

    return await fn({ evalJs, setOverlay, captureFrame, putNoteUpdate, wait: (ms) => new Promise((r) => setTimeout(r, ms)) });
  } finally {
    try { ws?.close(); } catch {}
    try { proc.kill('SIGKILL'); } catch {}
    try { server.close(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

async function encodeGif(outPath, frameItems) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const totalMs = frameItems.reduce((sum, item) => sum + item.delay, 0);

  // Prefer Pillow (MEDIANCUT + no dithering) for crisp zero-speckle UI/diagram GIFs
  const pyCheck = spawnSync('python', ['-c', 'import PIL'], { stdio: 'ignore' });
  if (pyCheck.status === 0) {
    const tmpFrames = fs.mkdtempSync(path.join(os.tmpdir(), 'notesketch-frames-'));
    try {
      const manifest = frameItems.map((item, idx) => {
        const pngPath = path.join(tmpFrames, `frame_${String(idx).padStart(3, '0')}.png`);
        fs.writeFileSync(pngPath, item.png);
        return { path: pngPath, delay: item.delay };
      });
      const manifestPath = path.join(tmpFrames, 'manifest.json');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));

      const pyScript = [
        'import json, sys',
        'from PIL import Image',
        'manifest = json.load(open(sys.argv[1]))',
        'out_path = sys.argv[2]',
        'frames = []',
        'delays = []',
        'for item in manifest:',
        '    im = Image.open(item["path"]).convert("RGB")',
        '    q = im.quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)',
        '    frames.append(q)',
        '    delays.append(int(item["delay"]))',
        'frames[0].save(out_path, save_all=True, append_images=frames[1:], duration=delays, loop=0, optimize=True, disposal=2)'
      ].join('\n');

      const pyRun = spawnSync('python', ['-c', pyScript, manifestPath, outPath], { encoding: 'utf8' });
      if (pyRun.status === 0) {
        const kb = Math.round(fs.statSync(outPath).size / 1024);
        console.log(`Generated ${outPath}: ${frameItems.length} frames, ${(totalMs / 1000).toFixed(1)}s, ${kb} KB (Pillow MEDIANCUT, dither=NONE)`);
        return;
      }
      console.warn('Pillow GIF encoding failed, falling back to @napi-rs/canvas:', pyRun.stderr);
    } finally {
      try { fs.rmSync(tmpFrames, { recursive: true, force: true }); } catch {}
    }
  }

  const encoder = new GifEncoder(WIDTH, HEIGHT, { repeat: 0, quality: 1 });
  for (const item of frameItems) {
    const img = await loadImage(item.png);
    const canvas = createCanvas(WIDTH, HEIGHT);
    canvas.getContext('2d').drawImage(img, 0, 0, WIDTH, HEIGHT);
    encoder.addFrame(canvas.data(), WIDTH, HEIGHT, { delay: item.delay });
  }
  const buf = encoder.finish();
  fs.writeFileSync(outPath, buf);
  console.log(`Generated ${outPath}: ${frameItems.length} frames, ${(totalMs / 1000).toFixed(1)}s, ${Math.round(buf.length / 1024)} KB (GifEncoder fallback)`);
}

/**
 * 1. Main Hero GIF (docs/demo.gif): Real Chromium recording of the actual RAG Architecture note,
 *    rich highlighted study notes, 2-container Dagre diagram + LaTeX + Python code card, and step playback.
 */
async function generateMainSuccessGif() {
  const ragFixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'rag-demo-fixture.json'), 'utf8'));
  const v = validateWhiteboard(ragFixture.whiteboard.elements);
  if (!v.valid) throw new Error('RAG fixture failed validation: ' + JSON.stringify(v));

  const emptyNote = {
    ...ragFixture,
    documentHtml: '<h1>RAG (Retrieval-Augmented Generation)</h1><p style="color:#64748b">Waiting for MCP assistant...</p>',
    highlights: [],
    whiteboard: { viewport: { x: 0, y: 0, zoom: 1 }, layers: ['default'], elements: [] }
  };

  const frames = await withLiveBrowserSession([emptyNote], async ({ evalJs, setOverlay, captureFrame, putNoteUpdate, wait }) => {
    const out = [];
    // Configure crisp 31% Notes / 69% Whiteboard split layout with sidebar collapsed
    await evalJs(`
      document.getElementById('toggle-sidebar-btn')?.click();
      const stage = document.getElementById('stage') || document.querySelector('.stage');
      if (stage) stage.style.setProperty('--split-notes-pct', '31%');
      window.dispatchEvent(new Event('resize'));
    `);
    await wait(250);

    // Frame 1: Prompt queued in MCP client
    await setOverlay({
      badge: 'MCP PROMPT (stdio)',
      color: '#2563eb',
      prompt: '"Explain RAG + draw pipeline with steps"',
      lines: [
        { text: '> create_note(mode="split", highlights + quizzes)', color: '#93c5fd' },
        { text: '> draw_diagram(containers: 2, Dagre LR) + latex + code', color: '#cbd5e1' }
      ]
    });
    await wait(150);
    out.push({ png: await captureFrame(), delay: 2000 });

    // Frame 2: Live SSE push from MCP server -> full RAG note + whiteboard renders in browser
    await putNoteUpdate(ragFixture.id, {
      documentHtml: ragFixture.documentHtml,
      highlights: ragFixture.highlights,
      whiteboard: ragFixture.whiteboard
    });
    await wait(450);
    await evalJs(`document.getElementById('wb-fit-btn')?.click();`);
    await wait(350);
    await setOverlay({
      badge: 'LIVE SSE SYNC (/api/events)',
      color: '#059669',
      prompt: 'valid: true | 0 overlaps | 0 crossings',
      lines: [
        { text: '> 49 elements rendered (containers, LaTeX, Python code)', color: '#6ee7b7' },
        { text: '> Playing Steps 1 -> 6 with sticky packet animation...', color: '#fde047' }
      ]
    });
    await wait(120);
    out.push({ png: await captureFrame(), delay: 2500 });

    // Frames 3..14: Click real Step Next button through Steps 1 -> 6, capturing smooth packet animation
    const stepMsgs = {
      1: 'Offline Indexing: Chunk PDFs & embed vectors',
      2: 'Offline Indexing: Upsert into Vector DB (HNSW)',
      3: 'Online Query: Student sends query -> embed',
      4: 'Top-K Cosine Search + similarity formula',
      5: 'Build grounded prompt + Python retrieval code',
      6: 'LLM generates cited answer back to student'
    };

    for (let step = 1; step <= 6; step++) {
      await evalJs(`document.getElementById('wb-step-next')?.click();`);
      await setOverlay({
        badge: `STEP ${step} / 6`,
        color: '#7c3aed',
        prompt: stepMsgs[step],
        lines: [
          { text: '> Progressive reveal + live arrow packet animation', color: '#c4b5fd' }
        ]
      });
      await wait(180);
      out.push({ png: await captureFrame(), delay: 550 });
      await wait(380);
      out.push({ png: await captureFrame(), delay: 550 });
    }

    // Final Frame: Show All (6) complete board cleanly
    await evalJs(`document.getElementById('wb-step-all')?.click();`);
    await setOverlay(null);
    await wait(250);
    out.push({ png: await captureFrame(), delay: 2200 });

    return out;
  });

  await encodeGif(path.join(__dirname, '..', 'docs', 'demo.gif'), frames);
}

/**
 * 2. Conditional Render-and-Check Loop GIF (docs/render-check.gif):
 *    Real Chromium recording showing an injected crossing error detected by validate_whiteboard,
 *    repaired live via update_element (SSE push), and played back cleanly.
 */
async function generateRenderCheckGif() {
  const baseElements = [
    { id: 'c_box', type: 'rect', groupId: 'g_c', x: 130, y: 20, w: 120, h: 46, color: '#2563eb', fill: 'rgba(37,99,235,0.1)', strokeWidth: 2 },
    { id: 'c_txt', type: 'text', groupId: 'g_c', x: 166, y: 34, text: 'Client', color: '#1e293b', fontSize: 15 },
    { id: 'c_ll', type: 'line', x1: 190, y1: 66, x2: 190, y2: 325, color: '#94a3b8', strokeWidth: 1.5, dashed: true },

    { id: 's_box', type: 'rect', groupId: 'g_s', x: 350, y: 20, w: 120, h: 46, color: '#059669', fill: 'rgba(5,150,105,0.1)', strokeWidth: 2 },
    { id: 's_txt', type: 'text', groupId: 'g_s', x: 384, y: 34, text: 'Server', color: '#1e293b', fontSize: 15 },
    { id: 's_ll', type: 'line', x1: 410, y1: 66, x2: 410, y2: 325, color: '#94a3b8', strokeWidth: 1.5, dashed: true },

    { id: 'a1', type: 'arrow', x1: 190, y1: 100, x2: 410, y2: 100, color: '#2563eb', strokeWidth: 2.2, step: 1, animate: true },
    { id: 't1', type: 'text', x: 256, y: 78, text: '1. SYN (seq=x)', color: '#2563eb', fontSize: 13 },

    { id: 'a2', type: 'arrow', x1: 410, y1: 180, x2: 190, y2: 180, color: '#059669', strokeWidth: 2.2, dashed: true, step: 2, animate: true },
    { id: 't2', type: 'text', x: 230, y: 158, text: '2. SYN-ACK (x+1,y)', color: '#059669', fontSize: 13 },

    { id: 'a3', type: 'arrow', x1: 190, y1: 265, x2: 410, y2: 265, color: '#7c3aed', strokeWidth: 2.2, step: 3, animate: true },
    { id: 't3', type: 'text', x: 252, y: 243, text: '3. ACK (y+1)', color: '#7c3aed', fontSize: 13 }
  ];

  const badElements = [
    ...baseElements,
    { id: 'cli_est', type: 'rect', groupId: 'g_ce', x: 215, y: 162, w: 122, h: 42, color: '#dc2626', fill: 'rgba(220,38,38,0.12)', strokeWidth: 2, step: 2 },
    { id: 'cli_est_t', type: 'text', groupId: 'g_ce', x: 230, y: 175, text: 'ESTABLISHED', color: '#991b1b', fontSize: 12.5 },
    { id: 'srv_est', type: 'rect', groupId: 'g_se', x: 250, y: 248, w: 122, h: 42, color: '#dc2626', fill: 'rgba(220,38,38,0.12)', strokeWidth: 2, step: 3 },
    { id: 'srv_est_t', type: 'text', groupId: 'g_se', x: 265, y: 261, text: 'ESTABLISHED', color: '#991b1b', fontSize: 12.5 }
  ];
  const vBad = validateWhiteboard(badElements);

  const fixedElements = [
    ...baseElements,
    { id: 'cli_est', type: 'rect', groupId: 'g_ce', x: 42, y: 170, w: 124, h: 42, color: '#2563eb', fill: 'rgba(37,99,235,0.1)', strokeWidth: 1.8, step: 2 },
    { id: 'cli_est_t', type: 'text', groupId: 'g_ce', x: 58, y: 183, text: 'ESTABLISHED', color: '#1e293b', fontSize: 12.5 },
    { id: 'srv_est', type: 'rect', groupId: 'g_se', x: 434, y: 255, w: 124, h: 42, color: '#059669', fill: 'rgba(5,150,105,0.1)', strokeWidth: 1.8, step: 3 },
    { id: 'srv_est_t', type: 'text', groupId: 'g_se', x: 450, y: 268, text: 'ESTABLISHED', color: '#1e293b', fontSize: 12.5 }
  ];
  const vGood = validateWhiteboard(fixedElements);
  if (!vGood.valid) throw new Error('Fixed render-check diagram invalid: ' + JSON.stringify(vGood));

  const tcpNote = {
    id: 'note_tcp_demo',
    title: 'TCP 3-Way Handshake',
    course: 'Networks',
    mode: 'split',
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-01T10:00:00.000Z',
    documentHtml: [
      '<h1>TCP 3-Way Handshake</h1>',
      '<p>Connection setup uses <mark data-hl="yellow">SYN → SYN-ACK → ACK</mark>:</p>',
      '<ul>',
      '<li><strong>Step 1:</strong> Client sends <code>SYN(seq=x)</code> → waits in <code>SYN_SENT</code>.</li>',
      '<li><strong>Step 2:</strong> Server replies <code>SYN-ACK(x+1, y)</code>; <mark data-hl="blue">Client → ESTABLISHED</mark>.</li>',
      '<li><strong>Step 3:</strong> Client sends <code>ACK(y+1)</code>; <mark data-hl="green">Server → ESTABLISHED</mark>.</li>',
      '</ul>'
    ].join(''),
    highlights: [],
    slides: [],
    quizzes: [],
    whiteboard: { viewport: { x: 0, y: 0, zoom: 1 }, layers: ['default'], elements: badElements }
  };

  const frames = await withLiveBrowserSession([tcpNote], async ({ evalJs, setOverlay, captureFrame, putNoteUpdate, wait }) => {
    const out = [];
    await evalJs(`
      document.getElementById('toggle-sidebar-btn')?.click();
      const stage = document.getElementById('stage') || document.querySelector('.stage');
      if (stage) stage.style.setProperty('--split-notes-pct', '36%');
      window.dispatchEvent(new Event('resize'));
      setTimeout(() => document.getElementById('wb-fit-btn')?.click(), 180);
    `);
    await wait(550);

    // Frame 1: Injected crossing error detected
    await setOverlay({
      badge: '1. INJECTED ERROR',
      color: '#dc2626',
      prompt: `validate_whiteboard: ${vBad.edgeCrossings.length} arrow crossings`,
      lines: [
        { text: '! SYN-ACK & ACK cut straight through ESTABLISHED boxes', color: '#fca5a5' },
        { text: '> calling update_element(cli_est, srv_est) outside lifelines', color: '#93c5fd' }
      ]
    });
    await wait(120);
    out.push({ png: await captureFrame(), delay: 3600 });

    // Frame 2: Live SSE repair via update_element
    await putNoteUpdate(tcpNote.id, { whiteboard: { viewport: { x: 0, y: 0, zoom: 1 }, layers: ['default'], elements: fixedElements } });
    await wait(400);
    await evalJs(`document.getElementById('wb-fit-btn')?.click();`);
    await wait(300);
    await setOverlay({
      badge: '2. REPAIRED VIA update_element',
      color: '#059669',
      prompt: 'valid: true | 0 overlaps | 0 crossings',
      lines: [
        { text: '> Client ESTABLISHED @ SYN-ACK; Server @ ACK', color: '#6ee7b7' },
        { text: '> Live SSE /api/events synced updated board', color: '#cbd5e1' }
      ]
    });
    await wait(120);
    out.push({ png: await captureFrame(), delay: 3200 });

    // Frames 3..11: Step 1 -> 3 live playback
    const prompts = {
      1: 'Client sends SYN(seq=x) -> Server',
      2: 'Server replies SYN-ACK -> Client ESTABLISHED',
      3: 'Client sends ACK(y+1) -> Server ESTABLISHED'
    };
    for (let step = 1; step <= 3; step++) {
      await evalJs(`document.getElementById('wb-step-next')?.click();`);
      await setOverlay({
        badge: `3. STEP ${step} / 3`,
        color: '#2563eb',
        prompt: prompts[step],
        lines: [{ text: '> Protocol-accurate state placement & packet animation', color: '#93c5fd' }]
      });
      for (let k = 0; k < 3; k++) {
        await wait(240);
        out.push({ png: await captureFrame(), delay: 450 });
      }
    }

    return out;
  });

  console.log(`TCP validation check: bad crossings=${vBad.edgeCrossings.length}, fixed=${vGood.edgeCrossings.length}`);
  await encodeGif(path.join(__dirname, '..', 'docs', 'render-check.gif'), frames);
}

(async () => {
  await generateMainSuccessGif();
  await generateRenderCheckGif();
})();
