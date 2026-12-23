#!/usr/bin/env node
const readline = require('node:readline');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { layoutDiagram, validateWhiteboard, getElementBounds, genId } = require('./lib/layout.js');
const { renderLatexToSvg } = require('./lib/latex.js');
const { generateTemplateElements } = require('./lib/templates.js');
const { importMermaidToElements } = require('./lib/mermaid.js');
const { buildChartElement } = require('./lib/charts.js');
const { encodeToon, sanitizeHtmlForLlm, normalizeElementsForToon } = require('./lib/toon.js');

const BASE_URL = (process.env.NOTESKETCH_URL || process.env.NOTING_URL || 'http://127.0.0.1:3456').replace(/\/+$/, '');
const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureLocalServerRunning() {
  const isDefaultLocal = /^http:\/\/(127\.0\.0\.1|localhost):3456$/.test(BASE_URL);
  if (!isDefaultLocal) return false;
  const serverPath = path.join(__dirname, 'server.js');
  const child = spawn(process.execPath, [serverPath], {
    cwd: __dirname,
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  child.unref();
  for (let i = 0; i < 15; i++) {
    await sleep(150);
    try {
      const probe = await fetch(`${BASE_URL}/api/notes`);
      if (probe.ok) return true;
    } catch {
      // Wait for startup
    }
  }
  return false;
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h1|h2|h3|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function escHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function compactValidation(v) {
  if (!v) return { valid: true };
  if (v.valid) return { valid: true, elementCount: v.elementCount };
  return v;
}

async function serializeOutput(data, format = 'toon') {
  if (format === 'json') {
    return JSON.stringify(data);
  }
  return encodeToon(data);
}

async function api(pathname, options = {}) {
  const url = `${BASE_URL}${pathname}`;
  const headers = Object.assign(
    { 'X-Client-Id': 'mcp-claude-connector' },
    options.body ? { 'Content-Type': 'application/json' } : {},
    options.headers || {}
  );
  let res;
  try {
    res = await fetch(url, { ...options, headers });
  } catch (err) {
    const started = await ensureLocalServerRunning();
    if (started) {
      res = await fetch(url, { ...options, headers });
    } else {
      throw new Error(`Cannot reach NoteSketch MCP at ${BASE_URL}. (${err.message})`);
    }
  }
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(json.error || `HTTP ${res.status} on ${pathname}`);
  }
  return json;
}

async function resolveNoteId(noteId) {
  if (noteId && typeof noteId === 'string') return noteId;
  const data = await api('/api/notes');
  if (data.activeNoteId) return data.activeNoteId;
  if (data.notes && data.notes[0]) return data.notes[0].id;
  throw new Error('No notes found. Create a note first.');
}

async function getAppendY(noteId, fallbackY = 80) {
  const data = await api(`/api/notes/${encodeURIComponent(noteId)}`);
  const els = (data.note && data.note.whiteboard && data.note.whiteboard.elements) || [];
  if (!els.length) return fallbackY;
  let maxBottom = 0;
  for (const el of els) {
    const b = getElementBounds(el);
    maxBottom = Math.max(maxBottom, b.y + b.h);
  }
  return Math.round(maxBottom + 56);
}

function shiftElementsY(elements, dy) {
  if (!dy) return elements;
  for (const el of elements) {
    if (Array.isArray(el.points)) {
      el.points = el.points.map((p) => ({ x: p.x, y: p.y + dy }));
    } else if (el.type === 'line' || el.type === 'arrow') {
      el.y1 += dy;
      el.y2 += dy;
      if (Array.isArray(el.waypoints)) {
        el.waypoints = el.waypoints.map((p) => ({ x: p.x, y: p.y + dy }));
      }
    } else {
      el.y = (el.y || 0) + dy;
    }
  }
  return elements;
}

const TOOLS = [
  {
    name: 'list_notes',
    description: 'List notes with IDs, titles, courses, modes, and counts (TOON by default).\nExample: {}',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['toon', 'json'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'read_note',
    description: 'Read active or specified note. Defaults to compact TOON (notes + normalized whiteboard table); set sections or raw=true for full raw JSON.\nExample: {"sections": ["notes", "whiteboard"]}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        sections: {
          type: 'array',
          items: { type: 'string', enum: ['notes', 'whiteboard', 'slides', 'quizzes', 'highlights'] }
        },
        raw: { type: 'boolean' },
        format: { type: 'string', enum: ['auto', 'toon', 'json'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'create_note',
    description: 'Create a note with HTML (headings, lists, <img>, <mark data-hl="yellow|green|blue|pink">).\nExample: {"title": "TCP Handshake", "course": "Networks", "mode": "split", "documentHtml": "<h1>TCP</h1><p><mark data-hl=\\"yellow\\">SYN -> SYN-ACK -> ACK</mark></p>"}',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        course: { type: 'string' },
        mode: { type: 'string', enum: ['notes', 'split', 'whiteboard'] },
        documentHtml: { type: 'string' }
      },
      required: ['title'],
      additionalProperties: false
    }
  },
  {
    name: 'update_note',
    description: 'Update note metadata/HTML or appendHtml to existing content.\nExample: {"mode": "split", "appendHtml": "<h2>Formula</h2><p><mark data-hl=\\"green\\">V = I * R</mark></p>"}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        title: { type: 'string' },
        course: { type: 'string' },
        mode: { type: 'string', enum: ['notes', 'split', 'whiteboard'] },
        documentHtml: { type: 'string' },
        appendHtml: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'draw_diagram',
    description: 'Auto-layout directed graph (branches/cycles, Dagre, text wrap, obstacle routing, containers, shapes: rect|ellipse|diamond|cylinder|cloud|actor|table, dashed/bidirectional/fill, steps, animate). Appends below existing board unless replace=true.\nExample: {"layout": "TB", "containers": [{"id": "c1", "title": "API"}], "nodes": [{"id": "u", "label": "User", "shape": "actor"}, {"id": "s", "label": "Auth?", "shape": "diamond", "container": "c1"}, {"id": "d", "label": "DB", "shape": "cylinder", "container": "c1"}], "edges": [{"from": "u", "to": "s", "animate": true, "step": 1}, {"from": "s", "to": "d", "bidirectional": true, "step": 2}]}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        replace: { type: 'boolean' },
        layout: { type: 'string', enum: ['TB', 'LR', 'BT', 'RL', 'vertical', 'horizontal'] },
        startX: { type: 'number' },
        startY: { type: 'number' },
        gapX: { type: 'number' },
        gapY: { type: 'number' },
        format: { type: 'string', enum: ['toon', 'json'] },
        containers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              color: { type: 'string' },
              fill: { type: 'string' },
              dashed: { type: 'boolean' }
            },
            required: ['id', 'title']
          }
        },
        nodes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              shape: { type: 'string', enum: ['rect', 'ellipse', 'diamond', 'cylinder', 'cloud', 'actor', 'table'] },
              container: { type: 'string' },
              color: { type: 'string' },
              fill: { type: 'string' },
              dashed: { type: 'boolean' },
              step: { type: 'number' },
              headers: { type: 'array', items: { type: 'string' } },
              rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' }
            },
            required: ['id', 'label']
          }
        },
        edges: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              from: { type: 'string' },
              to: { type: 'string' },
              label: { type: 'string' },
              kind: { type: 'string', enum: ['arrow', 'line'] },
              dashed: { type: 'boolean' },
              bidirectional: { type: 'boolean' },
              animate: { type: 'boolean' },
              step: { type: 'number' },
              color: { type: 'string' }
            },
            required: ['from', 'to']
          }
        }
      },
      required: ['nodes'],
      additionalProperties: false
    }
  },
  {
    name: 'draw_whiteboard_elements',
    description: 'Append/replace raw whiteboard elements (shapes, polygon, SVG path, pen curves, arrows, latex, code, chart, image).\nExample: {"elements": [{"type": "polygon", "points": [{"x":100,"y":100},{"x":180,"y":60},{"x":220,"y":140}], "color": "#7c3aed"}]}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        replace: { type: 'boolean' },
        format: { type: 'string', enum: ['toon', 'json'] },
        elements: { type: 'array', items: { type: 'object' } }
      },
      required: ['elements'],
      additionalProperties: false
    }
  },
  {
    name: 'render_whiteboard',
    description: 'Render whiteboard to PNG (960px max width by default, highRes=true for 1400px) with overlap/clipping validation.\nExample: {"noteId": "note_abc123"}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        background: { type: 'string' },
        highRes: { type: 'boolean' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'update_element',
    description: 'Move (dx/dy), resize, rotate, or restyle an element by ID.\nExample: {"elementId": "el_12ab34cd", "dx": 40, "patch": {"color": "#e11d48", "rotation": 15}}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        elementId: { type: 'string' },
        dx: { type: 'number' },
        dy: { type: 'number' },
        patch: { type: 'object' }
      },
      required: ['elementId'],
      additionalProperties: false
    }
  },
  {
    name: 'delete_element',
    description: 'Delete whiteboard element(s) by ID.\nExample: {"elementIds": ["el_12ab34cd"]}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        elementId: { type: 'string' },
        elementIds: { type: 'array', items: { type: 'string' } }
      },
      additionalProperties: false
    }
  },
  {
    name: 'validate_whiteboard',
    description: 'Check whiteboard for overlaps and clipped text.\nExample: {}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        format: { type: 'string', enum: ['toon', 'json'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'add_latex',
    description: 'Render LaTeX math equation onto whiteboard.\nExample: {"tex": "\\\\int_0^\\\\infty e^{-st} f(t)\\\\,dt", "fontSize": 22}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        tex: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        color: { type: 'string' },
        fontSize: { type: 'number' },
        step: { type: 'number' }
      },
      required: ['tex'],
      additionalProperties: false
    }
  },
  {
    name: 'add_code_block',
    description: 'Add a formatted code card onto whiteboard.\nExample: {"language": "python", "code": "y = np.fft.fft(x)"}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        code: { type: 'string' },
        language: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        step: { type: 'number' }
      },
      required: ['code'],
      additionalProperties: false
    }
  },
  {
    name: 'add_chart',
    description: 'Plot math equations or data series (line, bar, scatter) on whiteboard.\nExample: {"title": "Damped Wave", "equations": ["exp(-0.2*x)*cos(3*x)"], "xMin": 0, "xMax": 12}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        title: { type: 'string' },
        chartType: { type: 'string', enum: ['line', 'bar', 'scatter'] },
        equations: { type: 'array', items: { type: 'string' } },
        xMin: { type: 'number' },
        xMax: { type: 'number' },
        yMin: { type: 'number' },
        yMax: { type: 'number' },
        series: { type: 'array', items: { type: 'object' } },
        x: { type: 'number' },
        y: { type: 'number' },
        w: { type: 'number' },
        h: { type: 'number' },
        step: { type: 'number' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'add_template',
    description: 'Generate native diagram template: sequence, mindmap, neural_network, or packet.\nExample: {"template": "sequence", "participants": ["Client", "Server"], "messages": [{"from": "Client", "to": "Server", "label": "SYN", "step": 1, "animate": true}]}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        template: { type: 'string', enum: ['sequence', 'mindmap', 'neural_network', 'packet'] },
        replace: { type: 'boolean' },
        format: { type: 'string', enum: ['toon', 'json'] },
        title: { type: 'string' },
        participants: { type: 'array' },
        messages: { type: 'array' },
        root: { type: 'string' },
        branches: { type: 'array' },
        layers: { type: 'array' },
        fields: { type: 'array' },
        bitsPerRow: { type: 'number' }
      },
      required: ['template'],
      additionalProperties: false
    }
  },
  {
    name: 'import_mermaid',
    description: 'Convert Mermaid (flowchart/graph, sequenceDiagram, mindmap) into native editable whiteboard elements.\nExample: {"mermaid": "flowchart LR\\n  A[Signal] -->|FFT| B{Valid?}\\n  B -->|Yes| C[(DB)]"}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        mermaid: { type: 'string' },
        replace: { type: 'boolean' },
        format: { type: 'string', enum: ['toon', 'json'] }
      },
      required: ['mermaid'],
      additionalProperties: false
    }
  },
  {
    name: 'add_image',
    description: 'Download image URL or store base64 locally (validates type/size, keeps sourceUrl) and add to whiteboard and/or note <img>.\nExample: {"imageUrl": "https://example.com/plot.png", "target": "both", "caption": "Bode Plot"}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        imageUrl: { type: 'string' },
        dataUrl: { type: 'string' },
        base64: { type: 'string' },
        mimeType: { type: 'string' },
        target: { type: 'string', enum: ['whiteboard', 'note', 'both'] },
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        caption: { type: 'string' },
        step: { type: 'number' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'import_pdf_slides',
    description: 'Import PDF slides (filePath, pdfUrl, or dataUrl), extract text, and render PNG pages.\nExample: {"filePath": "./slides/lecture1.pdf", "maxPages": 15}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        filePath: { type: 'string' },
        pdfUrl: { type: 'string' },
        dataUrl: { type: 'string' },
        title: { type: 'string' },
        maxPages: { type: 'number' },
        replace: { type: 'boolean' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'manage_quiz',
    description: 'List, add, review, or delete note flashcards & MCQs.\nExample: {"action": "add", "items": [{"type": "mcq", "question": "Nyquist rate?", "choices": ["2B", "B"], "correctIndex": 0, "answer": "2B"}]}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        action: { type: 'string', enum: ['list', 'add', 'review', 'delete'] },
        replace: { type: 'boolean' },
        format: { type: 'string', enum: ['toon', 'json'] },
        quizId: { type: 'string' },
        correct: { type: 'boolean' },
        items: { type: 'array', items: { type: 'object' } }
      },
      required: ['action'],
      additionalProperties: false
    }
  },
  {
    name: 'clear_whiteboard',
    description: 'Clear all whiteboard elements on a note.\nExample: {}',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' }
      },
      additionalProperties: false
    }
  }
];

async function executeTool(name, args = {}) {
  if (name === 'list_notes') {
    const data = await api('/api/notes');
    const summary = (data.notes || []).map((n) => ({
      id: n.id,
      title: n.title,
      course: n.course || '',
      mode: n.mode || 'notes',
      updatedAt: n.updatedAt,
      highlights: Array.isArray(n.highlights) ? n.highlights.length : 0,
      slides: Array.isArray(n.slides) ? n.slides.length : 0,
      quizzes: Array.isArray(n.quizzes) ? n.quizzes.length : 0,
      wbElements: n.whiteboard && Array.isArray(n.whiteboard.elements) ? n.whiteboard.elements.length : 0
    }));
    const text = await serializeOutput({ activeNoteId: data.activeNoteId, notes: summary }, args.format || 'toon');
    return { content: [{ type: 'text', text }] };
  }

  if (name === 'read_note') {
    const id = await resolveNoteId(args.noteId);
    const data = await api(`/api/notes/${encodeURIComponent(id)}`);
    const n = data.note;

    if (args.raw === true) {
      const rawPayload = {
        id: n.id,
        title: n.title,
        course: n.course || '',
        mode: n.mode || 'notes',
        updatedAt: n.updatedAt,
        documentHtml: sanitizeHtmlForLlm(n.documentHtml),
        highlights: n.highlights || [],
        slides: (n.slides || []).map((s) => ({ id: s.id, pageNumber: s.pageNumber, title: s.title, imageUrl: s.imageUrl, text: s.text })),
        quizzes: n.quizzes || [],
        whiteboard: n.whiteboard || { viewport: { x: 0, y: 0, zoom: 1 }, elements: [] }
      };
      return { content: [{ type: 'text', text: JSON.stringify(rawPayload) }] };
    }

    const wantAll = Array.isArray(args.sections) && args.sections.length > 0;
    const secs = new Set(wantAll ? args.sections : ['notes', 'whiteboard']);

    const out = {
      id: n.id,
      title: n.title,
      course: n.course || '',
      mode: n.mode || 'notes',
      updatedAt: n.updatedAt,
      counts: {
        highlights: (n.highlights || []).length,
        slides: (n.slides || []).length,
        quizzes: (n.quizzes || []).length,
        wbElements: ((n.whiteboard && n.whiteboard.elements) || []).length
      }
    };

    if (secs.has('notes')) {
      out.documentHtml = sanitizeHtmlForLlm(n.documentHtml);
    }
    if (secs.has('highlights') && (n.highlights || []).length) {
      out.highlights = n.highlights;
    }
    if (secs.has('whiteboard')) {
      out.whiteboardElements = normalizeElementsForToon((n.whiteboard && n.whiteboard.elements) || []);
    }
    if (secs.has('slides') && (n.slides || []).length) {
      out.slides = n.slides.map((s) => ({
        id: s.id,
        page: s.pageNumber,
        title: s.title,
        imageUrl: s.imageUrl,
        text: String(s.text || '').slice(0, 600)
      }));
    }
    if (secs.has('quizzes') && (n.quizzes || []).length) {
      out.quizzes = n.quizzes.map((q) => ({
        id: q.id,
        type: q.type,
        question: q.question,
        answer: q.answer,
        mastery: q.mastery || 0,
        attempts: q.attempts || 0
      }));
    }

    const fmt = args.format === 'json' ? 'json' : 'toon';
    const text = await serializeOutput(out, fmt);
    return { content: [{ type: 'text', text }] };
  }

  if (name === 'create_note') {
    const html = args.documentHtml || '<p><br></p>';
    const data = await api('/api/notes', {
      method: 'POST',
      body: JSON.stringify({
        title: args.title || 'Untitled Study Note',
        course: args.course || '',
        mode: args.mode || 'notes',
        documentHtml: html,
        plainText: stripHtml(html)
      })
    });
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({ created: true, note: { id: data.note.id, title: data.note.title, course: data.note.course, mode: data.note.mode } })
      }]
    };
  }

  if (name === 'update_note') {
    const id = await resolveNoteId(args.noteId);
    const current = await api(`/api/notes/${encodeURIComponent(id)}`);
    const note = current.note;
    let nextHtml = typeof args.documentHtml === 'string' ? args.documentHtml : note.documentHtml;
    if (typeof args.appendHtml === 'string' && args.appendHtml.trim()) {
      nextHtml = `${note.documentHtml || ''}${args.appendHtml}`;
    }
    const updated = await api(`/api/notes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({
        title: typeof args.title === 'string' ? args.title : note.title,
        course: typeof args.course === 'string' ? args.course : note.course,
        mode: args.mode || note.mode,
        documentHtml: nextHtml,
        plainText: stripHtml(nextHtml)
      })
    });
    return { content: [{ type: 'text', text: JSON.stringify({ updated: true, id: updated.note.id, title: updated.note.title, mode: updated.note.mode }) }] };
  }

  if (name === 'draw_diagram') {
    const id = await resolveNoteId(args.noteId);
    const layoutArgs = { ...args };
    if (!args.replace && !Number.isFinite(args.startY)) {
      layoutArgs.startY = await getAppendY(id, 80);
    }
    const elements = layoutDiagram(layoutArgs);
    if (!elements.length) throw new Error('No diagram elements generated from nodes.');
    const res = await api(`/api/notes/${encodeURIComponent(id)}/whiteboard/elements`, {
      method: 'POST',
      body: JSON.stringify({ replace: Boolean(args.replace), elements })
    });
    const out = {
      ok: true,
      noteId: id,
      addedElements: res.addedCount,
      totalWhiteboardElements: res.note.whiteboard.elements.length,
      elements: normalizeElementsForToon(elements),
      validation: compactValidation(res.validation)
    };
    const text = await serializeOutput(out, args.format || 'toon');
    return { content: [{ type: 'text', text }] };
  }

  if (name === 'draw_whiteboard_elements') {
    const id = await resolveNoteId(args.noteId);
    const elements = Array.isArray(args.elements) ? args.elements : [];
    const res = await api(`/api/notes/${encodeURIComponent(id)}/whiteboard/elements`, {
      method: 'POST',
      body: JSON.stringify({ replace: Boolean(args.replace), elements })
    });
    const out = {
      ok: true,
      noteId: id,
      addedElements: res.addedCount,
      totalWhiteboardElements: res.note.whiteboard.elements.length,
      validation: compactValidation(res.validation)
    };
    const text = await serializeOutput(out, args.format || 'toon');
    return { content: [{ type: 'text', text }] };
  }

  if (name === 'render_whiteboard') {
    const id = await resolveNoteId(args.noteId);
    const bg = args.background ? `&bg=${encodeURIComponent(args.background)}` : '';
    const hr = args.highRes ? '&highRes=1' : '';
    const rendered = await api(`/api/notes/${encodeURIComponent(id)}/whiteboard/render.png?format=json${bg}${hr}`);
    return {
      content: [
        { type: 'image', data: rendered.base64, mimeType: 'image/png' },
        {
          type: 'text',
          text: JSON.stringify({
            noteId: id,
            width: rendered.width,
            height: rendered.height,
            validation: compactValidation(rendered.validation)
          })
        }
      ]
    };
  }

  if (name === 'update_element') {
    const id = await resolveNoteId(args.noteId);
    const res = await api(`/api/notes/${encodeURIComponent(id)}/whiteboard/elements/${encodeURIComponent(args.elementId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ dx: args.dx, dy: args.dy, patch: args.patch || {} })
    });
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, element: res.element, validation: compactValidation(res.validation) }) }] };
  }

  if (name === 'delete_element') {
    const id = await resolveNoteId(args.noteId);
    const ids = Array.isArray(args.elementIds) ? args.elementIds : (args.elementId ? [args.elementId] : []);
    if (!ids.length) throw new Error('Provide elementId or elementIds.');
    const deleted = [];
    for (const elId of ids) {
      await api(`/api/notes/${encodeURIComponent(id)}/whiteboard/elements/${encodeURIComponent(elId)}`, { method: 'DELETE' });
      deleted.push(elId);
    }
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, noteId: id, deletedIds: deleted }) }] };
  }

  if (name === 'validate_whiteboard') {
    const id = await resolveNoteId(args.noteId);
    const validation = await api(`/api/notes/${encodeURIComponent(id)}/whiteboard/validate`);
    const text = await serializeOutput({ noteId: id, ...validation }, args.format || 'toon');
    return { content: [{ type: 'text', text }] };
  }

  if (name === 'add_latex') {
    const id = await resolveNoteId(args.noteId);
    const rendered = renderLatexToSvg(args.tex, { color: args.color || '#1e293b', fontSize: args.fontSize || 22 });
    const autoY = Number.isFinite(args.y) ? args.y : await getAppendY(id, 120);
    const el = {
      id: genId('el'),
      type: 'latex',
      x: Number.isFinite(args.x) ? args.x : 120,
      y: autoY,
      w: rendered.width,
      h: rendered.height,
      tex: rendered.tex,
      color: args.color || '#1e293b',
      fontSize: args.fontSize || 22,
      ...(args.step !== undefined ? { step: args.step } : {})
    };
    const res = await api(`/api/notes/${encodeURIComponent(id)}/whiteboard/elements`, {
      method: 'POST',
      body: JSON.stringify({ elements: [el] })
    });
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, element: el, validation: compactValidation(res.validation) }) }] };
  }

  if (name === 'add_code_block') {
    const id = await resolveNoteId(args.noteId);
    const code = String(args.code || '');
    const lines = code.split('\n');
    const maxLen = Math.max(...lines.map((l) => l.length), 18);
    const w = Math.max(240, Math.min(720, Math.round(maxLen * 7.8 + 32)));
    const h = Math.max(76, Math.round(lines.length * 17 + 44));
    const autoY = Number.isFinite(args.y) ? args.y : await getAppendY(id, 120);
    const el = {
      id: genId('el'),
      type: 'code',
      x: Number.isFinite(args.x) ? args.x : 120,
      y: autoY,
      w,
      h,
      code,
      language: args.language || 'code',
      ...(args.step !== undefined ? { step: args.step } : {})
    };
    const res = await api(`/api/notes/${encodeURIComponent(id)}/whiteboard/elements`, {
      method: 'POST',
      body: JSON.stringify({ elements: [el] })
    });
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, element: el, validation: compactValidation(res.validation) }) }] };
  }

  if (name === 'add_chart') {
    const id = await resolveNoteId(args.noteId);
    const chartArgs = { ...args };
    if (!Number.isFinite(args.y)) chartArgs.y = await getAppendY(id, 100);
    const chartEl = buildChartElement(chartArgs);
    if (args.step !== undefined) chartEl.step = args.step;
    const res = await api(`/api/notes/${encodeURIComponent(id)}/whiteboard/elements`, {
      method: 'POST',
      body: JSON.stringify({ elements: [chartEl] })
    });
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          ok: true,
          element: { id: chartEl.id, type: 'chart', x: chartEl.x, y: chartEl.y, w: chartEl.w, h: chartEl.h, title: chartEl.title },
          validation: compactValidation(res.validation)
        })
      }]
    };
  }

  if (name === 'add_template') {
    const id = await resolveNoteId(args.noteId);
    const tplArgs = { ...args };
    if (!args.replace && !Number.isFinite(args.startY)) {
      tplArgs.startY = await getAppendY(id, 80);
    }
    const elements = generateTemplateElements(args.template, tplArgs);
    const res = await api(`/api/notes/${encodeURIComponent(id)}/whiteboard/elements`, {
      method: 'POST',
      body: JSON.stringify({ replace: Boolean(args.replace), elements })
    });
    const out = {
      ok: true,
      template: args.template,
      addedElements: res.addedCount,
      elements: normalizeElementsForToon(elements),
      validation: compactValidation(res.validation)
    };
    const text = await serializeOutput(out, args.format || 'toon');
    return { content: [{ type: 'text', text }] };
  }

  if (name === 'import_mermaid') {
    const id = await resolveNoteId(args.noteId);
    const elements = importMermaidToElements(args.mermaid);
    if (!args.replace) {
      const targetY = await getAppendY(id, 80);
      if (targetY > 80) {
        const minY = Math.min(...elements.map((e) => getElementBounds(e).y));
        shiftElementsY(elements, targetY - minY);
      }
    }
    const res = await api(`/api/notes/${encodeURIComponent(id)}/whiteboard/elements`, {
      method: 'POST',
      body: JSON.stringify({ replace: Boolean(args.replace), elements })
    });
    const out = {
      ok: true,
      addedElements: res.addedCount,
      elements: normalizeElementsForToon(elements),
      validation: compactValidation(res.validation)
    };
    const text = await serializeOutput(out, args.format || 'toon');
    return { content: [{ type: 'text', text }] };
  }

  if (name === 'add_image') {
    const id = await resolveNoteId(args.noteId);
    const saved = await api('/api/assets', {
      method: 'POST',
      body: JSON.stringify({
        imageUrl: args.imageUrl,
        dataUrl: args.dataUrl,
        base64: args.base64,
        mimeType: args.mimeType
      })
    });

    const target = args.target || 'whiteboard';
    const result = { ok: true, noteId: id, asset: saved };

    if (target === 'whiteboard' || target === 'both') {
      const maxW = 460;
      const scale = saved.width > maxW ? maxW / saved.width : 1;
      const w = Number.isFinite(args.width) ? args.width : Math.round((saved.width || 360) * scale);
      const h = Number.isFinite(args.height) ? args.height : Math.round((saved.height || 240) * (w / Math.max(1, saved.width || w)));
      const autoY = Number.isFinite(args.y) ? args.y : await getAppendY(id, 100);
      const imgEl = {
        id: genId('el'),
        type: 'image',
        x: Number.isFinite(args.x) ? args.x : 100,
        y: autoY,
        w,
        h,
        src: saved.url,
        ...(args.caption ? { caption: args.caption } : {}),
        ...(saved.sourceUrl ? { sourceUrl: saved.sourceUrl } : {}),
        ...(args.step !== undefined ? { step: args.step } : {})
      };
      const wbRes = await api(`/api/notes/${encodeURIComponent(id)}/whiteboard/elements`, {
        method: 'POST',
        body: JSON.stringify({ elements: [imgEl] })
      });
      result.whiteboardElement = imgEl;
      result.validation = compactValidation(wbRes.validation);
    }

    if (target === 'note' || target === 'both') {
      const cur = await api(`/api/notes/${encodeURIComponent(id)}`);
      const note = cur.note;
      const captionText = args.caption || (saved.sourceUrl ? `Source: ${saved.sourceUrl}` : '');
      const capHtml = captionText ? `<figcaption class="note-image-caption">${escHtml(captionText)}</figcaption>` : '';
      const figHtml = `<figure class="note-image-card" contenteditable="false"><img src="${escHtml(saved.url)}" alt="${escHtml(args.caption || 'Study image')}" />${capHtml}</figure><p><br></p>`;
      const nextHtml = `${note.documentHtml || ''}${figHtml}`;
      await api(`/api/notes/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({ documentHtml: nextHtml, plainText: stripHtml(nextHtml) })
      });
      result.insertedIntoNote = true;
    }

    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  }

  if (name === 'import_pdf_slides') {
    const id = await resolveNoteId(args.noteId);
    const res = await api(`/api/notes/${encodeURIComponent(id)}/slides/import-pdf`, {
      method: 'POST',
      body: JSON.stringify({
        filePath: args.filePath,
        pdfUrl: args.pdfUrl,
        dataUrl: args.dataUrl,
        title: args.title,
        maxPages: args.maxPages,
        replace: Boolean(args.replace)
      })
    });
    return { content: [{ type: 'text', text: JSON.stringify(res) }] };
  }

  if (name === 'manage_quiz') {
    const id = await resolveNoteId(args.noteId);
    if (args.action === 'list') {
      const cur = await api(`/api/notes/${encodeURIComponent(id)}`);
      const quizzes = (cur.note.quizzes || []).map((q) => ({
        id: q.id,
        type: q.type,
        question: q.question,
        answer: q.answer,
        mastery: q.mastery || 0,
        attempts: q.attempts || 0
      }));
      const text = await serializeOutput({ noteId: id, total: quizzes.length, quizzes }, args.format || 'toon');
      return { content: [{ type: 'text', text }] };
    }
    if (args.action === 'add') {
      const res = await api(`/api/notes/${encodeURIComponent(id)}/quizzes`, {
        method: 'POST',
        body: JSON.stringify({ items: args.items || [], replace: Boolean(args.replace) })
      });
      return { content: [{ type: 'text', text: JSON.stringify(res) }] };
    }
    if (args.action === 'review') {
      if (!args.quizId) throw new Error('quizId is required for action="review".');
      const res = await api(`/api/notes/${encodeURIComponent(id)}/quizzes/${encodeURIComponent(args.quizId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ correct: Boolean(args.correct) })
      });
      return { content: [{ type: 'text', text: JSON.stringify(res) }] };
    }
    if (args.action === 'delete') {
      if (!args.quizId) throw new Error('quizId is required for action="delete".');
      const res = await api(`/api/notes/${encodeURIComponent(id)}/quizzes/${encodeURIComponent(args.quizId)}`, {
        method: 'DELETE'
      });
      return { content: [{ type: 'text', text: JSON.stringify(res) }] };
    }
    throw new Error(`Unknown quiz action: ${args.action}`);
  }

  if (name === 'clear_whiteboard') {
    const id = await resolveNoteId(args.noteId);
    const current = await api(`/api/notes/${encodeURIComponent(id)}`);
    const wb = current.note.whiteboard || { viewport: { x: 0, y: 0, zoom: 1 }, elements: [] };
    await api(`/api/notes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({
        whiteboard: { viewport: wb.viewport || { x: 0, y: 0, zoom: 1 }, layers: wb.layers, elements: [] }
      })
    });
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, noteId: id, cleared: true }) }] };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function sendMessage(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  sendMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  if (method === 'initialize') {
    const requested = params && params.protocolVersion;
    const protocolVersion = SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[SUPPORTED_VERSIONS.length - 1];
    sendResult(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'notesketch-mcp', version: '2.1.0' }
    });
    return;
  }

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return;
  }

  if (method === 'ping') {
    if (!isNotification) sendResult(id, {});
    return;
  }

  if (method === 'tools/list') {
    sendResult(id, { tools: TOOLS });
    return;
  }

  if (method === 'tools/call') {
    const toolName = params && params.name;
    const toolArgs = (params && params.arguments) || {};
    try {
      const result = await executeTool(toolName, toolArgs);
      sendResult(id, result);
    } catch (err) {
      sendResult(id, {
        isError: true,
        content: [{ type: 'text', text: err.message || String(err) }]
      });
    }
    return;
  }

  if (!isNotification) {
    sendError(id, -32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    sendError(null, -32700, `Parse error: ${err.message}`);
    return;
  }
  handleRequest(parsed).catch((err) => {
    if (parsed.id !== undefined && parsed.id !== null) {
      sendError(parsed.id, -32603, err.message || 'Internal error');
    }
  });
});
