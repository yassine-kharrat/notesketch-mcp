const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { exec } = require('node:child_process');

const { renderLatexToSvg } = require('./lib/latex.js');
const { validateWhiteboard } = require('./lib/layout.js');
const { renderWhiteboardToPng } = require('./lib/board-render.js');
const { storeImageFromInput, importPdfSlides, isInsideDir } = require('./lib/assets.js');

const DEFAULT_PORT = Number(process.env.PORT) || 3456;
const DEFAULT_HOST = process.env.HOST || '127.0.0.1';
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.ico': 'image/x-icon'
};

function generateId(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY'
  });
  res.end(body);
}

function isAllowedHostHeader(hostHeader) {
  if (!hostHeader) return true;
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(String(hostHeader).trim());
}

function isAllowedBrowserOrigin(req) {
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite === 'cross-site') return false;

  const origin = req.headers.origin;
  if (origin) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
      return false;
    }
    const reqHost = req.headers.host;
    if (reqHost) {
      const reqPort = reqHost.includes(':') ? reqHost.split(':')[1] : '80';
      const origPort = parsed.port || '80';
      if (reqPort !== origPort) return false;
    }
  }
  return true;
}

function readRequestBody(req, maxBytes = 40 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readRequestBody(req);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

function createAppServer(options = {}) {
  const dataDir = options.dataDir || process.env.NOTESKETCH_DATA_DIR || process.env.NOTING_DATA_DIR || path.join(ROOT_DIR, 'data');
  const assetsDir = path.join(dataDir, 'assets');
  const dbFile = path.join(dataDir, 'db.json');
  const sseClients = new Set();

  function ensureStorage() {
    fs.mkdirSync(assetsDir, { recursive: true });
    if (!fs.existsSync(dbFile)) {
      const now = new Date().toISOString();
      const starterNote = {
        id: generateId('note'),
        title: 'Welcome — Study Notebook',
        course: 'IMT Atlantique',
        mode: 'notes',
        createdAt: now,
        updatedAt: now,
        documentHtml: [
          '<h1>Study Notes + Whiteboard</h1>',
          '<p>This space is built to stay out of your way while you study. Everything saves automatically to your disk.</p>',
          '<ul>',
          '<li><strong>Paste screenshots</strong> anywhere with <code>Ctrl+V</code> (in Notes or directly on the Whiteboard).</li>',
          '<li><strong>Highlight</strong> important ideas: select text and pick a color, or press <code>Ctrl+H</code>.</li>',
          '<li><strong>Switch modes</strong> at the top between <strong>Notes</strong>, <strong>Split</strong>, and <strong>Whiteboard</strong>—they share the same page.</li>',
          '</ul>',
          '<blockquote><mark data-hl="yellow">Tip:</mark> Use the Highlighter marker in Whiteboard mode to annotate lecture slide screenshots, or click <em>Send to Whiteboard</em> on any image.</blockquote>'
        ].join(''),
        plainText: '',
        highlights: [],
        slides: [],
        quizzes: [],
        whiteboard: {
          viewport: { x: 0, y: 0, zoom: 1 },
          layers: [{ id: 'layer_default', name: 'Default', visible: true, locked: false }],
          elements: [
            {
              id: generateId('el'),
              type: 'rect',
              x: 120,
              y: 110,
              w: 220,
              h: 88,
              color: '#2563eb',
              fill: 'rgba(37, 99, 235, 0.08)',
              strokeWidth: 2
            },
            {
              id: generateId('el'),
              type: 'text',
              x: 145,
              y: 142,
              text: 'Concept / Lecture Slide',
              color: '#1e293b',
              fontSize: 18
            },
            {
              id: generateId('el'),
              type: 'arrow',
              x1: 345,
              y1: 154,
              x2: 455,
              y2: 154,
              color: '#475569',
              strokeWidth: 2.5
            },
            {
              id: generateId('el'),
              type: 'rect',
              x: 460,
              y: 110,
              w: 230,
              h: 88,
              color: '#059669',
              fill: 'rgba(5, 150, 105, 0.08)',
              strokeWidth: 2
            },
            {
              id: generateId('el'),
              type: 'text',
              x: 486,
              y: 142,
              text: 'Key Proof / Diagram',
              color: '#1e293b',
              fontSize: 18
            }
          ]
        }
      };
      writeDb({ version: 1, activeNoteId: starterNote.id, notes: [starterNote] });
    }
  }

  function readDb() {
    ensureStorage();
    try {
      const raw = fs.readFileSync(dbFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed.notes)) parsed.notes = [];
      return parsed;
    } catch (err) {
      console.error('Failed to read db.json:', err);
      return { version: 1, activeNoteId: null, notes: [] };
    }
  }

  function writeDb(db) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpFile = `${dbFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tmpFile, dbFile);
  }

  function broadcastEvent(event, payload, sourceClientId = null) {
    const data = JSON.stringify({ event, payload, sourceClientId, ts: Date.now() });
    for (const client of sseClients) {
      client.write(`event: update\ndata: ${data}\n\n`);
    }
  }

  function sanitizeNote(input, existing = null) {
    const now = new Date().toISOString();
    const base = existing || {
      id: generateId('note'),
      title: 'Untitled Note',
      course: '',
      mode: 'notes',
      createdAt: now,
      updatedAt: now,
      documentHtml: '<p><br></p>',
      plainText: '',
      highlights: [],
      slides: [],
      quizzes: [],
      whiteboard: {
        viewport: { x: 0, y: 0, zoom: 1 },
        layers: [{ id: 'layer_default', name: 'Default', visible: true, locked: false }],
        elements: []
      }
    };

    const validModes = new Set(['notes', 'whiteboard', 'split']);
    const baseWb = base.whiteboard || { viewport: { x: 0, y: 0, zoom: 1 }, elements: [] };
    const wbInput = input.whiteboard && typeof input.whiteboard === 'object' ? input.whiteboard : null;

    return {
      id: base.id,
      title: typeof input.title === 'string' ? input.title.slice(0, 200) : base.title,
      course: typeof input.course === 'string' ? input.course.slice(0, 80) : base.course,
      mode: validModes.has(input.mode) ? input.mode : base.mode,
      createdAt: base.createdAt,
      updatedAt: now,
      documentHtml: typeof input.documentHtml === 'string' ? input.documentHtml : base.documentHtml,
      plainText: typeof input.plainText === 'string' ? input.plainText : base.plainText,
      highlights: Array.isArray(input.highlights) ? input.highlights : (base.highlights || []),
      slides: Array.isArray(input.slides) ? input.slides : (base.slides || []),
      quizzes: Array.isArray(input.quizzes) ? input.quizzes : (base.quizzes || []),
      whiteboard: wbInput
        ? {
            viewport: wbInput.viewport || baseWb.viewport,
            layers: Array.isArray(wbInput.layers) ? wbInput.layers : (baseWb.layers || [{ id: 'layer_default', name: 'Default', visible: true, locked: false }]),
            elements: Array.isArray(wbInput.elements) ? wbInput.elements : (baseWb.elements || [])
          }
        : baseWb
    };
  }

  function serveStaticFile(res, filePath) {
    fs.readFile(filePath, (err, content) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ['.html', '.css', '.js', '.mjs'].includes(ext) ? 'no-cache' : 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(content);
    });
  }

  function handleApi(req, res, urlObj) {
    const pathname = urlObj.pathname;
    const method = req.method;
    const clientId = req.headers['x-client-id'] || null;
    const assetOpts = {
      allowPrivateFetch: options.allowPrivateFetch === true,
      ...(options.allowedPdfDirs ? { allowedPdfDirs: options.allowedPdfDirs } : {})
    };

    if (method === 'OPTIONS' || !isAllowedBrowserOrigin(req)) {
      return sendJson(res, 403, { error: 'Forbidden: cross-origin API access is disabled.' });
    }

    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (method === 'GET' && pathname === '/api/capabilities') {
      sendJson(res, 200, {
        name: 'notesketch-mcp',
        version: 2,
        description: 'Local note-taking and whiteboard API with MCP support, diagrams, LaTeX, charts, PDF slides, and quizzes.',
        endpoints: {
          listNotes: 'GET /api/notes',
          getNote: 'GET /api/notes/:id',
          createNote: 'POST /api/notes',
          updateNote: 'PUT /api/notes/:id',
          deleteNote: 'DELETE /api/notes/:id',
          appendWhiteboardElements: 'POST /api/notes/:id/whiteboard/elements',
          updateWhiteboardElement: 'PATCH /api/notes/:id/whiteboard/elements/:elId',
          deleteWhiteboardElement: 'DELETE /api/notes/:id/whiteboard/elements/:elId',
          renderWhiteboardPng: 'GET /api/notes/:id/whiteboard/render.png',
          validateWhiteboard: 'GET /api/notes/:id/whiteboard/validate',
          importPdfSlides: 'POST /api/notes/:id/slides/import-pdf',
          manageQuizzes: 'POST /api/notes/:id/quizzes',
          updateQuiz: 'PATCH /api/notes/:id/quizzes/:quizId',
          renderLatex: 'POST /api/render/latex',
          uploadAsset: 'POST /api/assets',
          liveEvents: 'GET /api/events'
        },
        whiteboardElementTypes: {
          rect: '{ id, type: "rect", x, y, w, h, color, fill, strokeWidth, dashed?, rotation?, step?, layerId? }',
          ellipse: '{ id, type: "ellipse", x, y, w, h, color, fill, strokeWidth, dashed?, rotation?, step? }',
          diamond: '{ id, type: "diamond", x, y, w, h, color, fill, strokeWidth, dashed?, rotation?, step? }',
          cylinder: '{ id, type: "cylinder", x, y, w, h, color, fill, strokeWidth, step? }',
          cloud: '{ id, type: "cloud", x, y, w, h, color, fill, strokeWidth, step? }',
          actor: '{ id, type: "actor", x, y, w, h, color, strokeWidth, step? }',
          table: '{ id, type: "table", x, y, w, h, title, headers, rows, color, fill, step? }',
          container: '{ id, type: "container", x, y, w, h, title, color, fill, dashed?, step? }',
          line: '{ id, type: "line", x1, y1, x2, y2, waypoints?, color, strokeWidth, dashed?, step? }',
          arrow: '{ id, type: "arrow", x1, y1, x2, y2, waypoints?, color, strokeWidth, dashed?, bidirectional?, animate?, step? }',
          pen: '{ id, type: "pen", points: [{x, y}], color, strokeWidth }',
          highlighter: '{ id, type: "highlighter", points: [{x, y}], color, strokeWidth }',
          polygon: '{ id, type: "polygon", points: [{x, y}], color, fill, strokeWidth }',
          path: '{ id, type: "path", x, y, w, h, d, color, fill, strokeWidth }',
          text: '{ id, type: "text", x, y, text, color, fontSize, rotation?, step? }',
          latex: '{ id, type: "latex", x, y, w, h, tex, color, fontSize, step? }',
          code: '{ id, type: "code", x, y, w, h, code, language, step? }',
          chart: '{ id, type: "chart", x, y, w, h, chartType, title, series, step? }',
          image: '{ id, type: "image", x, y, w, h, src, caption?, sourceUrl?, step? }'
        }
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/render/latex.svg') {
      const tex = urlObj.searchParams.get('tex') || '';
      const color = urlObj.searchParams.get('color') || '#1e293b';
      const fontSize = Number(urlObj.searchParams.get('fontSize')) || 20;
      try {
        const rendered = renderLatexToSvg(tex, { color, fontSize });
        res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
        res.end(rendered.svg);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (method === 'POST' && pathname === '/api/render/latex') {
      readJsonBody(req)
        .then((body) => {
          const rendered = renderLatexToSvg(body.tex, {
            color: body.color || '#1e293b',
            fontSize: body.fontSize || 20,
            display: body.display !== false
          });
          sendJson(res, 200, rendered);
        })
        .catch((err) => sendJson(res, 400, { error: err.message }));
      return;
    }

    if (method === 'GET' && pathname === '/api/notes') {
      const db = readDb();
      sendJson(res, 200, {
        activeNoteId: db.activeNoteId,
        notes: db.notes
      });
      return;
    }

    if (method === 'PUT' && pathname === '/api/state') {
      readJsonBody(req)
        .then((body) => {
          const db = readDb();
          if (typeof body.activeNoteId === 'string') {
            db.activeNoteId = body.activeNoteId;
            writeDb(db);
          }
          sendJson(res, 200, { ok: true, activeNoteId: db.activeNoteId });
        })
        .catch((err) => sendJson(res, 400, { error: err.message }));
      return;
    }

    if (method === 'POST' && pathname === '/api/notes') {
      readJsonBody(req)
        .then((body) => {
          const db = readDb();
          const note = sanitizeNote(body);
          db.notes.unshift(note);
          db.activeNoteId = note.id;
          writeDb(db);
          broadcastEvent('note_created', { id: note.id, note }, clientId);
          sendJson(res, 201, { note });
        })
        .catch((err) => sendJson(res, 400, { error: err.message }));
      return;
    }

    const wbRenderMatch = pathname.match(/^\/api\/notes\/([^/]+)\/whiteboard\/render\.png$/);
    if (method === 'GET' && wbRenderMatch) {
      const noteId = decodeURIComponent(wbRenderMatch[1]);
      const db = readDb();
      const note = db.notes.find((n) => n.id === noteId);
      if (!note) return sendJson(res, 404, { error: 'Note not found' });
      try {
        const elements = (note.whiteboard && note.whiteboard.elements) || [];
        const highRes = urlObj.searchParams.get('highRes') === '1' || urlObj.searchParams.get('highRes') === 'true';
        const maxWidthParam = Number(urlObj.searchParams.get('maxWidth'));
        const rendered = renderWhiteboardToPng(elements, {
          assetsDir,
          background: urlObj.searchParams.get('bg') || '#fcfbf8',
          highRes,
          ...(Number.isFinite(maxWidthParam) && maxWidthParam > 0 ? { maxWidth: maxWidthParam } : {})
        });
        if (urlObj.searchParams.get('format') === 'json') {
          const validation = validateWhiteboard(elements);
          return sendJson(res, 200, {
            width: rendered.width,
            height: rendered.height,
            mimeType: 'image/png',
            base64: rendered.pngBuffer.toString('base64'),
            validation
          });
        }
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        res.end(rendered.pngBuffer);
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    const wbValidateMatch = pathname.match(/^\/api\/notes\/([^/]+)\/whiteboard\/validate$/);
    if (method === 'GET' && wbValidateMatch) {
      const noteId = decodeURIComponent(wbValidateMatch[1]);
      const db = readDb();
      const note = db.notes.find((n) => n.id === noteId);
      if (!note) return sendJson(res, 404, { error: 'Note not found' });
      const elements = (note.whiteboard && note.whiteboard.elements) || [];
      sendJson(res, 200, validateWhiteboard(elements));
      return;
    }

    const wbElementIdMatch = pathname.match(/^\/api\/notes\/([^/]+)\/whiteboard\/elements\/([^/]+)$/);
    if (wbElementIdMatch) {
      const noteId = decodeURIComponent(wbElementIdMatch[1]);
      const elId = decodeURIComponent(wbElementIdMatch[2]);

      if (method === 'PATCH') {
        readJsonBody(req)
          .then((body) => {
            const db = readDb();
            const note = db.notes.find((n) => n.id === noteId);
            if (!note) return sendJson(res, 404, { error: 'Note not found' });
            const elements = (note.whiteboard && note.whiteboard.elements) || [];
            const idx = elements.findIndex((e) => e.id === elId);
            if (idx === -1) return sendJson(res, 404, { error: `Element ${elId} not found` });

            const existing = elements[idx];
            const patch = body.patch && typeof body.patch === 'object' ? body.patch : body;
            const updated = { ...existing, ...patch, id: existing.id };
            if (Number.isFinite(body.dx) || Number.isFinite(body.dy)) {
              const dx = Number(body.dx) || 0;
              const dy = Number(body.dy) || 0;
              if (Array.isArray(updated.points)) {
                updated.points = updated.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
              } else if (updated.type === 'line' || updated.type === 'arrow') {
                updated.x1 += dx; updated.y1 += dy;
                updated.x2 += dx; updated.y2 += dy;
                if (Array.isArray(updated.waypoints)) {
                  updated.waypoints = updated.waypoints.map((p) => ({ x: p.x + dx, y: p.y + dy }));
                }
              } else {
                updated.x = (updated.x || 0) + dx;
                updated.y = (updated.y || 0) + dy;
              }
            }
            elements[idx] = updated;
            note.updatedAt = new Date().toISOString();
            writeDb(db);
            broadcastEvent('note_updated', { id: note.id, note }, clientId);
            sendJson(res, 200, { ok: true, element: updated, validation: validateWhiteboard(elements) });
          })
          .catch((err) => sendJson(res, 400, { error: err.message }));
        return;
      }

      if (method === 'DELETE') {
        const db = readDb();
        const note = db.notes.find((n) => n.id === noteId);
        if (!note) return sendJson(res, 404, { error: 'Note not found' });
        const elements = (note.whiteboard && note.whiteboard.elements) || [];
        const before = elements.length;
        note.whiteboard.elements = elements.filter((e) => e.id !== elId);
        if (note.whiteboard.elements.length === before) {
          return sendJson(res, 404, { error: `Element ${elId} not found` });
        }
        for (const el of note.whiteboard.elements) {
          if (el.startBinding && el.startBinding.elementId === elId) delete el.startBinding;
          if (el.endBinding && el.endBinding.elementId === elId) delete el.endBinding;
        }
        note.updatedAt = new Date().toISOString();
        writeDb(db);
        broadcastEvent('note_updated', { id: note.id, note }, clientId);
        sendJson(res, 200, { ok: true, deletedId: elId, remainingCount: note.whiteboard.elements.length });
        return;
      }
    }

    const wbElementsMatch = pathname.match(/^\/api\/notes\/([^/]+)\/whiteboard\/elements$/);
    if (method === 'POST' && wbElementsMatch) {
      const noteId = decodeURIComponent(wbElementsMatch[1]);
      readJsonBody(req)
        .then((body) => {
          const db = readDb();
          const note = db.notes.find((n) => n.id === noteId);
          if (!note) return sendJson(res, 404, { error: 'Note not found' });
          const incoming = Array.isArray(body.elements) ? body.elements : (body.element ? [body.element] : []);
          if (!incoming.length) return sendJson(res, 400, { error: 'No elements provided' });

          const added = incoming.map((el) => ({
            id: el.id || generateId('el'),
            ...el
          }));
          if (!note.whiteboard) note.whiteboard = { viewport: { x: 0, y: 0, zoom: 1 }, elements: [] };
          if (body.replace === true) {
            note.whiteboard.elements = added;
          } else {
            note.whiteboard.elements.push(...added);
          }
          note.updatedAt = new Date().toISOString();
          writeDb(db);
          broadcastEvent('note_updated', { id: note.id, note }, clientId);
          sendJson(res, 200, {
            ok: true,
            addedCount: added.length,
            note,
            validation: validateWhiteboard(note.whiteboard.elements)
          });
        })
        .catch((err) => sendJson(res, 400, { error: err.message }));
      return;
    }

    const pdfImportMatch = pathname.match(/^\/api\/notes\/([^/]+)\/slides\/import-pdf$/);
    if (method === 'POST' && pdfImportMatch) {
      const noteId = decodeURIComponent(pdfImportMatch[1]);
      readJsonBody(req)
        .then(async (body) => {
          const db = readDb();
          const note = db.notes.find((n) => n.id === noteId);
          if (!note) return sendJson(res, 404, { error: 'Note not found' });
          const imported = await importPdfSlides(body, assetsDir, assetOpts);
          if (!Array.isArray(note.slides)) note.slides = [];
          if (body.replace === true) note.slides = imported.slides;
          else note.slides.push(...imported.slides);
          note.updatedAt = new Date().toISOString();
          writeDb(db);
          broadcastEvent('note_updated', { id: note.id, note }, clientId);
          sendJson(res, 200, { ok: true, ...imported, totalNoteSlides: note.slides.length });
        })
        .catch((err) => sendJson(res, 400, { error: err.message }));
      return;
    }

    const quizItemMatch = pathname.match(/^\/api\/notes\/([^/]+)\/quizzes\/([^/]+)$/);
    if (quizItemMatch) {
      const noteId = decodeURIComponent(quizItemMatch[1]);
      const quizId = decodeURIComponent(quizItemMatch[2]);
      if (method === 'PATCH') {
        readJsonBody(req)
          .then((body) => {
            const db = readDb();
            const note = db.notes.find((n) => n.id === noteId);
            if (!note) return sendJson(res, 404, { error: 'Note not found' });
            note.quizzes = note.quizzes || [];
            const q = note.quizzes.find((item) => item.id === quizId);
            if (!q) return sendJson(res, 404, { error: 'Quiz item not found' });
            if (typeof body.correct === 'boolean') {
              q.attempts = (q.attempts || 0) + 1;
              if (body.correct) {
                q.correctCount = (q.correctCount || 0) + 1;
                q.mastery = Math.min(5, (q.mastery || 0) + 1);
              } else {
                q.mastery = Math.max(0, (q.mastery || 0) - 1);
              }
              q.lastReviewedAt = new Date().toISOString();
            }
            Object.assign(q, body.patch || {});
            note.updatedAt = new Date().toISOString();
            writeDb(db);
            broadcastEvent('note_updated', { id: note.id, note }, clientId);
            sendJson(res, 200, { ok: true, quiz: q });
          })
          .catch((err) => sendJson(res, 400, { error: err.message }));
        return;
      }
      if (method === 'DELETE') {
        const db = readDb();
        const note = db.notes.find((n) => n.id === noteId);
        if (!note) return sendJson(res, 404, { error: 'Note not found' });
        note.quizzes = (note.quizzes || []).filter((q) => q.id !== quizId);
        note.updatedAt = new Date().toISOString();
        writeDb(db);
        broadcastEvent('note_updated', { id: note.id, note }, clientId);
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    const quizzesMatch = pathname.match(/^\/api\/notes\/([^/]+)\/quizzes$/);
    if (method === 'POST' && quizzesMatch) {
      const noteId = decodeURIComponent(quizzesMatch[1]);
      readJsonBody(req)
        .then((body) => {
          const db = readDb();
          const note = db.notes.find((n) => n.id === noteId);
          if (!note) return sendJson(res, 404, { error: 'Note not found' });
          const incoming = Array.isArray(body.items) ? body.items : (body.item ? [body.item] : []);
          if (!incoming.length) return sendJson(res, 400, { error: 'Provide quiz items.' });
          note.quizzes = note.quizzes || [];
          const added = incoming.map((item) => ({
            id: item.id || generateId('quiz'),
            type: item.type === 'mcq' ? 'mcq' : 'flashcard',
            question: String(item.question || ''),
            answer: String(item.answer || ''),
            ...(Array.isArray(item.choices) ? { choices: item.choices.map(String) } : {}),
            ...(Number.isInteger(item.correctIndex) ? { correctIndex: item.correctIndex } : {}),
            ...(item.explanation ? { explanation: String(item.explanation) } : {}),
            mastery: Number.isFinite(item.mastery) ? item.mastery : 0,
            attempts: Number.isFinite(item.attempts) ? item.attempts : 0,
            correctCount: Number.isFinite(item.correctCount) ? item.correctCount : 0,
            lastReviewedAt: null
          }));
          if (body.replace === true) note.quizzes = added;
          else note.quizzes.push(...added);
          note.updatedAt = new Date().toISOString();
          writeDb(db);
          broadcastEvent('note_updated', { id: note.id, note }, clientId);
          sendJson(res, 201, { ok: true, added, total: note.quizzes.length });
        })
        .catch((err) => sendJson(res, 400, { error: err.message }));
      return;
    }

    const noteBeaconMatch = pathname.match(/^\/api\/notes\/([^/]+)\/beacon$/);
    if (method === 'POST' && noteBeaconMatch) {
      const noteId = decodeURIComponent(noteBeaconMatch[1]);
      readJsonBody(req)
        .then((body) => {
          const db = readDb();
          const idx = db.notes.findIndex((n) => n.id === noteId);
          if (idx === -1) return sendJson(res, 404, { error: 'Note not found' });
          const updated = sanitizeNote(body, db.notes[idx]);
          db.notes[idx] = updated;
          writeDb(db);
          sendJson(res, 200, { ok: true });
        })
        .catch((err) => sendJson(res, 400, { error: err.message }));
      return;
    }

    const noteMatch = pathname.match(/^\/api\/notes\/([^/]+)$/);
    if (noteMatch) {
      const noteId = decodeURIComponent(noteMatch[1]);

      if (method === 'GET') {
        const db = readDb();
        const note = db.notes.find((n) => n.id === noteId);
        if (!note) return sendJson(res, 404, { error: 'Note not found' });
        sendJson(res, 200, { note });
        return;
      }

      if (method === 'PUT') {
        readJsonBody(req)
          .then((body) => {
            const db = readDb();
            const idx = db.notes.findIndex((n) => n.id === noteId);
            if (idx === -1) return sendJson(res, 404, { error: 'Note not found' });
            const updated = sanitizeNote(body, db.notes[idx]);
            db.notes[idx] = updated;
            writeDb(db);
            broadcastEvent('note_updated', { id: updated.id, note: updated }, clientId);
            sendJson(res, 200, { note: updated });
          })
          .catch((err) => sendJson(res, 400, { error: err.message }));
        return;
      }

      if (method === 'DELETE') {
        const db = readDb();
        const idx = db.notes.findIndex((n) => n.id === noteId);
        if (idx === -1) return sendJson(res, 404, { error: 'Note not found' });
        db.notes.splice(idx, 1);
        if (db.activeNoteId === noteId) {
          db.activeNoteId = db.notes[0] ? db.notes[0].id : null;
        }
        writeDb(db);
        broadcastEvent('note_deleted', { id: noteId }, clientId);
        sendJson(res, 200, { ok: true, activeNoteId: db.activeNoteId });
        return;
      }
    }

    if (method === 'POST' && pathname === '/api/assets') {
      readJsonBody(req)
        .then(async (body) => {
          const saved = await storeImageFromInput(body, assetsDir, assetOpts);
          sendJson(res, 201, saved);
        })
        .catch((err) => sendJson(res, 400, { error: err.message }));
      return;
    }

    sendJson(res, 404, { error: 'API route not found' });
  }

  ensureStorage();

  const server = http.createServer((req, res) => {
    if (!isAllowedHostHeader(req.headers.host)) {
      return sendJson(res, 403, { error: 'Forbidden: invalid Host header.' });
    }
    const urlObj = new URL(req.url, `http://${req.headers.host || `${DEFAULT_HOST}:${DEFAULT_PORT}`}`);
    const pathname = urlObj.pathname;

    if (pathname.startsWith('/api/')) {
      handleApi(req, res, urlObj);
      return;
    }

    if (pathname.startsWith('/assets/')) {
      const safeName = path.basename(decodeURIComponent(pathname.slice('/assets/'.length)));
      const assetPath = path.join(assetsDir, safeName);
      if (!isInsideDir(assetsDir, assetPath)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      serveStaticFile(res, assetPath);
      return;
    }

    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const fullPath = path.normalize(path.join(PUBLIC_DIR, relPath));
    if (!isInsideDir(PUBLIC_DIR, fullPath)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    serveStaticFile(res, fullPath);
  });

  return { server, dataDir, assetsDir, dbFile, readDb, writeDb };
}

function openBrowser(url) {
  if (process.platform === 'win32') {
    exec(`start "" "${url}"`);
  } else if (process.platform === 'darwin') {
    exec(`open "${url}"`);
  } else {
    exec(`xdg-open "${url}"`);
  }
}

if (require.main === module) {
  const { server, dataDir } = createAppServer();
  server.listen(DEFAULT_PORT, DEFAULT_HOST, () => {
    const appUrl = `http://${DEFAULT_HOST}:${DEFAULT_PORT}`;
    console.log(`NoteSketch MCP study app running at ${appUrl}`);
    console.log(`Data directory: ${dataDir}`);
    if (process.argv.includes('--open')) {
      openBrowser(appUrl);
    }
  });
}

module.exports = {
  createAppServer
};
