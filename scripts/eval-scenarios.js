#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { encodingForModel } = require('js-tiktoken');

const { createAppServer } = require('../server.js');
const { decodeToon } = require('../lib/toon.js');

const clEnc = encodingForModel('gpt-4');
const tok = (s) => clEnc.encode(String(s || '')).length;

function createSamplePdfBuffer(text = 'Lecture 4: TCP Congestion Control and AIMD') {
  const streamContent = `BT /F1 18 Tf 50 720 Td (${text}) Tj ET`;
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(streamContent, 'ascii')} >> stream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += o;
  }
  const xref = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

function startMcp(baseUrl) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'mcp-server.js')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, NOTESKETCH_URL: baseUrl }
  });
  let buf = '';
  const pending = new Map();
  let nextId = 1;
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    }
  });
  const req = (method, params) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  };
  return {
    req,
    notify: (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'),
    close: () => child.kill()
  };
}

async function runEval() {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'notesketch-eval-'));
  const { server } = createAppServer({ dataDir: tmpData, allowPrivateFetch: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR42mP8z8AARAwMBAAJAQEB2l2qWwAAAABJRU5ErkJggg==', 'base64');
  const imgServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(pngBytes);
  });
  await new Promise((r) => imgServer.listen(0, '127.0.0.1', r));
  const sampleImgUrl = `http://127.0.0.1:${imgServer.address().port}/diagram.png`;

  const mcp = startMcp(baseUrl);
  await mcp.req('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'eval', version: '1.0' } });
  mcp.notify('notifications/initialized', {});

  async function measureTask(id, label, fn) {
    let calls = 0;
    let tokens = 0;
    const t0 = performance.now();
    const call = async (name, args = {}) => {
      calls++;
      tokens += tok(JSON.stringify({ name, arguments: args }));
      const res = await mcp.req('tools/call', { name, arguments: args });
      assert.ok(!res.isError, `${name} failed: ${JSON.stringify(res)}`);
      for (const item of res.content || []) {
        if (item.type === 'text') tokens += tok(item.text);
        if (item.type === 'image') {
          // Parse width/height from sibling text metadata for pixel-accurate vision token estimate
          const metaItem = (res.content || []).find((c) => c.type === 'text');
          const meta = metaItem ? JSON.parse(metaItem.text) : { width: 960, height: 500 };
          tokens += Math.ceil((meta.width * meta.height) / 750);
        }
      }
      return res;
    };

    let ok = false;
    let error = null;
    try {
      await fn(call);
      ok = true;
    } catch (err) {
      error = err.message;
    }
    const ms = Math.round(performance.now() - t0);
    return { id, label, ok, calls, tokens, ms, error };
  }

  const results = [];

  try {
    // 1. Draw a TCP 3-way handshake
    results.push(await measureTask('T01', 'Draw TCP 3-way handshake (stepped + animated)', async (call) => {
      const c = JSON.parse((await call('create_note', { title: 'TCP Handshake', course: 'Networks', mode: 'split' })).content[0].text);
      const r = await decodeToon((await call('add_template', {
        noteId: c.note.id,
        template: 'sequence',
        participants: ['Client', 'Server'],
        messages: [
          { from: 'Client', to: 'Server', label: 'SYN', step: 1, animate: true },
          { from: 'Server', to: 'Client', label: 'SYN-ACK', dashed: true, step: 2, animate: true },
          { from: 'Client', to: 'Server', label: 'ACK', step: 3, animate: true }
        ]
      })).content[0].text);
      assert.equal(r.validation.valid, true);
    }));

    // 2. Build RAG architecture diagram with containers + cycles
    results.push(await measureTask('T02', 'Build 2-container RAG diagram + note', async (call) => {
      const c = JSON.parse((await call('create_note', {
        title: 'RAG Pipeline',
        mode: 'split',
        documentHtml: '<h1>RAG</h1><p><mark data-hl="yellow">Retrieval-Augmented Generation</mark></p>'
      })).content[0].text);
      const r = await decodeToon((await call('draw_diagram', {
        noteId: c.note.id,
        layout: 'LR',
        containers: [{ id: 'idx', title: 'Indexing' }, { id: 'qry', title: 'Query' }],
        nodes: [
          { id: 'd', label: 'Docs', container: 'idx' },
          { id: 'v', label: 'Vector DB', shape: 'cylinder', container: 'idx' },
          { id: 'u', label: 'User', shape: 'actor', container: 'qry' },
          { id: 'l', label: 'LLM', shape: 'cloud', container: 'qry' }
        ],
        edges: [
          { from: 'd', to: 'v', label: 'embed' },
          { from: 'u', to: 'l', label: 'prompt' },
          { from: 'l', to: 'v', label: 'Top-K', bidirectional: true, dashed: true }
        ]
      })).content[0].text);
      assert.equal(r.validation.valid, true);
    }));

    // 3. Detect intentional overlap, inspect via render_whiteboard, and fix via update_element
    results.push(await measureTask('T03', 'Detect overlap, inspect PNG, and repair by ID', async (call) => {
      const c = JSON.parse((await call('create_note', { title: 'Overlap Repair', mode: 'whiteboard' })).content[0].text);
      const nid = c.note.id;
      const bad = JSON.parse((await call('draw_whiteboard_elements', {
        noteId: nid,
        format: 'json',
        elements: [
          { id: 'box_a', type: 'rect', x: 100, y: 100, w: 160, h: 70, color: '#2563eb' },
          { id: 'box_b', type: 'rect', x: 150, y: 120, w: 160, h: 70, color: '#e11d48' }
        ]
      })).content[0].text);
      assert.equal(bad.validation.valid, false);
      assert.ok(bad.validation.overlaps.length >= 1);
      await call('render_whiteboard', { noteId: nid });
      const fixed = JSON.parse((await call('update_element', { noteId: nid, elementId: 'box_b', dx: 180, dy: -20 })).content[0].text);
      assert.equal(fixed.validation.valid, true);
    }));

    // 4. Summarize imported PDF slides into structured note + board
    results.push(await measureTask('T04', 'Import PDF slides and summarize into note + board', async (call) => {
      const c = JSON.parse((await call('create_note', { title: 'Congestion Control', mode: 'split' })).content[0].text);
      const nid = c.note.id;
      const pdf = createSamplePdfBuffer('TCP AIMD: Additive Increase Multiplicative Decrease');
      const imp = JSON.parse((await call('import_pdf_slides', {
        noteId: nid,
        dataUrl: `data:application/pdf;base64,${pdf.toString('base64')}`,
        title: 'tcp_aimd.pdf'
      })).content[0].text);
      assert.ok(imp.slides[0].text.includes('AIMD'));
      await call('update_note', {
        noteId: nid,
        appendHtml: `<p>Summary of <strong>${imp.slides[0].title}</strong>: ${imp.slides[0].text}</p>`
      });
      const d = await decodeToon((await call('draw_diagram', {
        noteId: nid,
        nodes: [{ id: 'ai', label: 'Additive Increase (+1 MSS)' }, { id: 'loss', label: 'Packet Loss?', shape: 'diamond' }, { id: 'md', label: 'Multiplicative Decrease (/2)' }],
        edges: [{ from: 'ai', to: 'loss' }, { from: 'loss', to: 'md', label: 'yes' }, { from: 'md', to: 'ai', dashed: true }]
      })).content[0].text);
      assert.equal(d.validation.valid, true);
    }));

    // 5. Plot LaTeX formula + equation chart
    results.push(await measureTask('T05', 'Add LaTeX equation and damped oscillation plot', async (call) => {
      const c = JSON.parse((await call('create_note', { title: 'Control Theory', mode: 'whiteboard' })).content[0].text);
      const nid = c.note.id;
      const l = JSON.parse((await call('add_latex', { noteId: nid, tex: 'y(t) = e^{-0.2 t}\\cos(3t)', x: 80, y: 60 })).content[0].text);
      assert.equal(l.validation.valid, true);
      const ch = JSON.parse((await call('add_chart', { noteId: nid, title: 'Damped Response', equations: ['exp(-0.2*x)*cos(3*x)', 'exp(-0.2*x)'], xMin: 0, xMax: 12 })).content[0].text);
      assert.equal(ch.validation.valid, true);
    }));

    // 6. Convert Mermaid flowchart to native editable elements
    results.push(await measureTask('T06', 'Import Mermaid flowchart to native elements', async (call) => {
      const c = JSON.parse((await call('create_note', { title: 'Compiler Pass', mode: 'whiteboard' })).content[0].text);
      const r = await decodeToon((await call('import_mermaid', {
        noteId: c.note.id,
        mermaid: 'flowchart LR\n  subgraph Frontend\n    A[Lexer] -->|tokens| B{Valid Syntax?}\n  end\n  B -->|yes| C[(IR Store)]'
      })).content[0].text);
      assert.equal(r.validation.valid, true);
      assert.ok(r.addedElements >= 7);
    }));

    // 7. Build IPv4 packet frame layout
    results.push(await measureTask('T07', 'Generate 32-bit IPv4 packet header layout', async (call) => {
      const c = JSON.parse((await call('create_note', { title: 'IPv4 Header', mode: 'whiteboard' })).content[0].text);
      const r = await decodeToon((await call('add_template', { noteId: c.note.id, template: 'packet' })).content[0].text);
      assert.equal(r.validation.valid, true);
    }));

    // 8. Build neural network layer template + code block
    results.push(await measureTask('T08', 'Generate MLP template + PyTorch code card', async (call) => {
      const c = JSON.parse((await call('create_note', { title: 'MLP Layers', mode: 'whiteboard' })).content[0].text);
      const nid = c.note.id;
      const tpl = await decodeToon((await call('add_template', {
        noteId: nid,
        template: 'neural_network',
        layers: [{ name: 'Input', size: 3 }, { name: 'Hidden', size: 4 }, { name: 'Output', size: 2 }]
      })).content[0].text);
      assert.equal(tpl.validation.valid, true);
      const code = JSON.parse((await call('add_code_block', { noteId: nid, language: 'python', code: 'nn.Sequential(nn.Linear(3,4), nn.ReLU(), nn.Linear(4,2))' })).content[0].text);
      assert.equal(code.validation.valid, true);
    }));

    // 9. Ingest external image with local storage + source attribution
    results.push(await measureTask('T09', 'Download image URL, attribute source, and insert in both panes', async (call) => {
      const c = JSON.parse((await call('create_note', { title: 'Reference Plot', mode: 'split' })).content[0].text);
      const nid = c.note.id;
      const img = JSON.parse((await call('add_image', {
        noteId: nid,
        imageUrl: sampleImgUrl,
        target: 'both',
        caption: 'Reference Signal',
        width: 240,
        height: 180
      })).content[0].text);
      assert.equal(img.asset.sourceUrl, sampleImgUrl);
      assert.equal(img.insertedIntoNote, true);
      const read = await decodeToon((await call('read_note', { noteId: nid, sections: ['notes'] })).content[0].text);
      assert.ok(read.documentHtml.includes('/assets/'));
    }));

    // 10. Generate quiz & track mastery review
    results.push(await measureTask('T10', 'Generate study quiz and record review mastery', async (call) => {
      const c = JSON.parse((await call('create_note', { title: 'DSP Review', mode: 'notes' })).content[0].text);
      const nid = c.note.id;
      const added = JSON.parse((await call('manage_quiz', {
        noteId: nid,
        action: 'add',
        items: [{ type: 'mcq', question: 'Nyquist min rate?', choices: ['2B', 'B'], correctIndex: 0, answer: '2B' }]
      })).content[0].text);
      await call('manage_quiz', { noteId: nid, action: 'review', quizId: added.added[0].id, correct: true });
      const listed = await decodeToon((await call('manage_quiz', { noteId: nid, action: 'list' })).content[0].text);
      assert.equal(listed.quizzes[0].mastery, 1);
    }));
  } finally {
    mcp.close();
    server.close();
    imgServer.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }

  console.log('\n=== 10 Scripted End-to-End MCP Scenarios (Real stdio JSON-RPC + cl100k_base BPE) ===');
  let passCount = 0;
  let sumCalls = 0;
  let sumTok = 0;
  let sumMs = 0;
  for (const r of results) {
    if (r.ok) passCount++;
    sumCalls += r.calls;
    sumTok += r.tokens;
    sumMs += r.ms;
    console.log(`${r.id} | ${r.ok ? 'PASS' : 'FAIL'} | calls: ${r.calls} | tok: ${String(r.tokens).padStart(4)} | ${String(r.ms).padStart(4)}ms | ${r.label}${r.error ? ' -> ' + r.error : ''}`);
  }
  console.log(`TOTAL: ${passCount}/${results.length} (${Math.round((passCount / results.length) * 100)}%) | Avg calls: ${(sumCalls / results.length).toFixed(1)} | Avg tokens: ${Math.round(sumTok / results.length)} | Total time: ${sumMs}ms`);
  if (passCount !== results.length) process.exit(1);
}

runEval().catch((err) => {
  console.error(err);
  process.exit(1);
});
