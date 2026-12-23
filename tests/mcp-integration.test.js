const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const { createAppServer } = require('../server.js');
const { decodeToon } = require('../lib/toon.js');

function startMcpClient(baseUrl) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'mcp-server.js')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, NOTESKETCH_URL: baseUrl }
  });

  let buf = '';
  const pending = new Map();
  let nextId = 1;

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString();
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

  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  function notify(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async function callTool(name, args = {}) {
    const res = await request('tools/call', { name, arguments: args });
    assert.ok(!res.isError, `Tool ${name} returned error: ${JSON.stringify(res)}`);
    return res;
  }

  return {
    request,
    notify,
    callTool,
    close: () => child.kill()
  };
}

function createSamplePdfBuffer(text = 'IMT Atlantique Signal Processing') {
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
  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

test('End-to-end MCP tools, PNG rendering, image URL attribution, PDF slides, quizzes, and backward compatibility', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'notesketch-e2e-'));
  // Seed a legacy-format note (no slides, quizzes, or layers fields) to verify backward compatibility
  fs.writeFileSync(
    path.join(tmpData, 'db.json'),
    JSON.stringify({
      version: 1,
      activeNoteId: 'legacy_1',
      notes: [{
        id: 'legacy_1',
        title: 'Legacy Note',
        course: 'Math',
        mode: 'notes',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        documentHtml: '<p>Legacy content</p>',
        plainText: 'Legacy content',
        highlights: [],
        whiteboard: { viewport: { x: 0, y: 0, zoom: 1 }, elements: [] }
      }]
    }),
    'utf8'
  );

  const { server } = createAppServer({ dataDir: tmpData, allowPrivateFetch: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Tiny remote HTTP image server for add_image URL download test
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR42mP8z8AARAwMjIwgBgAAJgEC/V7V3i8AAAAASUVORK5CYII=', 'base64');
  const imgServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(pngBytes);
  });
  await new Promise((resolve) => imgServer.listen(0, '127.0.0.1', resolve));
  const remoteImgUrl = `http://127.0.0.1:${imgServer.address().port}/sample.png`;

  const mcp = startMcpClient(baseUrl);
  try {
    const init = await mcp.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'integration-test', version: '1.0' }
    });
    assert.equal(init.serverInfo.name, 'notesketch-mcp');
    mcp.notify('notifications/initialized', {});

    // Verify all tools exist and have examples in descriptions
    const { tools } = await mcp.request('tools/list', {});
    const toolNames = tools.map((t) => t.name);
    for (const reqTool of [
      'list_notes', 'read_note', 'create_note', 'update_note',
      'draw_diagram', 'draw_whiteboard_elements', 'render_whiteboard',
      'update_element', 'delete_element', 'validate_whiteboard',
      'add_latex', 'add_code_block', 'add_chart', 'add_template',
      'import_mermaid', 'add_image', 'import_pdf_slides', 'manage_quiz', 'clear_whiteboard'
    ]) {
      assert.ok(toolNames.includes(reqTool), `Missing tool: ${reqTool}`);
    }
    for (const t of tools) {
      assert.ok(t.description.includes('Example:'), `Tool ${t.name} missing Example in description`);
    }

    // Legacy note still reads cleanly (both TOON default and raw JSON)
    const legacyToonText = (await mcp.callTool('read_note', { noteId: 'legacy_1' })).content[0].text;
    const legacyToon = await decodeToon(legacyToonText);
    assert.equal(legacyToon.title, 'Legacy Note');

    const legacyRaw = JSON.parse((await mcp.callTool('read_note', { noteId: 'legacy_1', raw: true })).content[0].text);
    assert.equal(legacyRaw.title, 'Legacy Note');

    // list_notes defaults to compact TOON
    const listToon = await decodeToon((await mcp.callTool('list_notes', {})).content[0].text);
    assert.ok(Array.isArray(listToon.notes) && listToon.notes.length >= 1);

    // Create a fresh note
    const created = JSON.parse((await mcp.callTool('create_note', { title: 'Course Test', course: 'IMT', mode: 'split' })).content[0].text);
    const noteId = created.note.id;

    // Draw diagram with containers, cycle, shapes, steps, and animation
    const diagRes = JSON.parse((await mcp.callTool('draw_diagram', {
      noteId,
      layout: 'TB',
      format: 'json',
      containers: [{ id: 'c1', title: 'Protocol Layer' }],
      nodes: [
        { id: 'a', label: 'Sender', shape: 'actor' },
        { id: 'b', label: 'Packet Check', shape: 'diamond', container: 'c1' },
        { id: 'c', label: 'Store', shape: 'cylinder', container: 'c1' }
      ],
      edges: [
        { from: 'a', to: 'b', label: 'SYN', animate: true, step: 1 },
        { from: 'b', to: 'c', bidirectional: true, step: 2 },
        { from: 'b', to: 'a', label: 'NACK', dashed: true, step: 3 }
      ]
    })).content[0].text);
    assert.equal(diagRes.validation.valid, true);
    const firstElId = diagRes.elements[0].id;

    // Update & delete individual element
    const updRes = JSON.parse((await mcp.callTool('update_element', {
      noteId,
      elementId: firstElId,
      dx: 12,
      patch: { rotation: 5 }
    })).content[0].text);
    assert.equal(updRes.element.rotation, 5);

    // Add LaTeX, code block, chart, freeform polygon/path, and image from URL
    await mcp.callTool('add_latex', { noteId, tex: 'E = mc^2', x: 600, y: 100 });
    await mcp.callTool('add_code_block', { noteId, language: 'python', code: 'x = [1, 2, 3]', x: 600, y: 180 });
    await mcp.callTool('add_chart', { noteId, title: 'Sine', equations: ['sin(x)'], xMin: 0, xMax: 6.28, x: 600, y: 310 });
    await mcp.callTool('draw_whiteboard_elements', {
      noteId,
      elements: [
        { type: 'polygon', points: [{ x: 100, y: 500 }, { x: 160, y: 470 }, { x: 190, y: 530 }], color: '#7c3aed' },
        { type: 'path', x: 240, y: 470, w: 100, h: 60, d: 'M 0 30 Q 50 0 100 30', color: '#059669' }
      ]
    });

    const imgRes = JSON.parse((await mcp.callTool('add_image', {
      noteId,
      imageUrl: remoteImgUrl,
      target: 'both',
      x: 420,
      y: 470,
      width: 120,
      height: 120,
      caption: 'Downloaded Diagram'
    })).content[0].text);
    assert.equal(imgRes.asset.sourceUrl, remoteImgUrl);
    assert.equal(imgRes.insertedIntoNote, true);
    assert.ok(imgRes.asset.url.startsWith('/assets/'));

    // Render whiteboard to PNG via MCP
    const rendered = await mcp.callTool('render_whiteboard', { noteId });
    const imgContent = rendered.content.find((c) => c.type === 'image');
    assert.ok(imgContent && imgContent.mimeType === 'image/png');
    const decodedPng = Buffer.from(imgContent.data, 'base64');
    assert.equal(decodedPng.subarray(0, 4).toString('hex'), '89504e47');

    // Delete an element
    await mcp.callTool('delete_element', { noteId, elementId: firstElId });

    // Import PDF slides
    const pdfBuf = createSamplePdfBuffer('Fourier Transform Slide 1');
    const pdfRes = JSON.parse((await mcp.callTool('import_pdf_slides', {
      noteId,
      dataUrl: `data:application/pdf;base64,${pdfBuf.toString('base64')}`,
      title: 'Lecture1.pdf'
    })).content[0].text);
    assert.equal(pdfRes.importedPages, 1);
    assert.ok(pdfRes.slides[0].text.includes('Fourier'));
    assert.ok(pdfRes.slides[0].imageUrl.startsWith('/assets/'));

    // Quizzes & progress tracking
    const qAdd = JSON.parse((await mcp.callTool('manage_quiz', {
      noteId,
      action: 'add',
      items: [{
        type: 'mcq',
        question: 'Nyquist rate?',
        choices: ['2B', 'B'],
        correctIndex: 0,
        answer: '2B'
      }]
    })).content[0].text);
    const quizId = qAdd.added[0].id;
    const qRev = JSON.parse((await mcp.callTool('manage_quiz', {
      noteId,
      action: 'review',
      quizId,
      correct: true
    })).content[0].text);
    assert.equal(qRev.quiz.mastery, 1);
    assert.equal(qRev.quiz.attempts, 1);

    // Note HTML has <img> stored locally; raw: true returns full JSON and sections filtering omits whiteboard
    const finalNote = JSON.parse((await mcp.callTool('read_note', { noteId, raw: true })).content[0].text);
    assert.ok(finalNote.documentHtml.includes('<img src="/assets/'));
    assert.equal(finalNote.slides.length, 1);
    assert.equal(finalNote.quizzes.length, 1);

    const notesOnly = await decodeToon((await mcp.callTool('read_note', { noteId, sections: ['notes'] })).content[0].text);
    assert.ok(notesOnly.documentHtml.includes('<img src="/assets/'));
    assert.equal(notesOnly.whiteboardElements, undefined);

    // Appending onto existing note & whiteboard places new diagram cleanly below without overlapping
    await mcp.callTool('update_note', { noteId, appendHtml: '<p>Appended section</p>' });
    const appDiag = await decodeToon((await mcp.callTool('draw_diagram', {
      noteId,
      nodes: [{ id: 'n1', label: 'Appended Node 1' }, { id: 'n2', label: 'Appended Node 2' }],
      edges: [{ from: 'n1', to: 'n2' }]
    })).content[0].text);
    assert.equal(appDiag.validation.valid, true);
    const afterAppend = JSON.parse((await mcp.callTool('read_note', { noteId, raw: true })).content[0].text);
    assert.ok(afterAppend.documentHtml.includes('Appended section'));
    assert.ok(afterAppend.whiteboard.elements.some((e) => e.type === 'latex'));
  } finally {
    mcp.close();
    server.close();
    imgServer.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
