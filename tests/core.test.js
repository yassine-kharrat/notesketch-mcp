const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { layoutDiagram, validateWhiteboard, sizeNodeForText } = require('../lib/layout.js');
const { renderLatexToSvg } = require('../lib/latex.js');
const { renderWhiteboardToPng } = require('../lib/board-render.js');
const { generateTemplateElements } = require('../lib/templates.js');
const { importMermaidToElements } = require('../lib/mermaid.js');
const { buildChartElement, compileMathExpression } = require('../lib/charts.js');
const { storeImageFromInput } = require('../lib/assets.js');
const { encodeToon, decodeToon, sanitizeHtmlForLlm, normalizeElementsForToon } = require('../lib/toon.js');

test('Priority 1: Dagre auto-layout handles branches, cycles, containers, and rich shapes without overlaps', () => {
  const elements = layoutDiagram({
    layout: 'TB',
    containers: [
      { id: 'net', title: 'IMT Network Layer', color: '#2563eb' }
    ],
    nodes: [
      { id: 'user', label: 'Student Client', shape: 'actor' },
      { id: 'gw', label: 'API Gateway with Very Long Descriptive Title That Wraps', shape: 'rect', container: 'net' },
      { id: 'check', label: 'Cache Hit?', shape: 'diamond', container: 'net', fill: 'rgba(234,179,8,0.15)' },
      { id: 'db', label: 'PostgreSQL', shape: 'cylinder', container: 'net' },
      { id: 'ext', label: 'Cloud Auth', shape: 'cloud' },
      { id: 'tbl', label: 'Routing Table', shape: 'table', headers: ['Prefix', 'Next'], rows: [['10.0/8', 'eth0']] }
    ],
    edges: [
      { from: 'user', to: 'gw', label: 'GET /notes', animate: true, step: 1 },
      { from: 'gw', to: 'check', step: 2 },
      { from: 'check', to: 'db', label: 'miss', bidirectional: true, step: 3 },
      { from: 'check', to: 'gw', label: 'cycle retry', dashed: true, step: 4 },
      { from: 'gw', to: 'ext', label: 'JWT', dashed: true },
      { from: 'gw', to: 'tbl' }
    ]
  });

  const types = new Set(elements.map((e) => e.type));
  for (const expected of ['container', 'actor', 'rect', 'diamond', 'cylinder', 'cloud', 'table', 'arrow', 'text']) {
    assert.ok(types.has(expected), `Expected element type ${expected}`);
  }

  const validation = validateWhiteboard(elements);
  assert.equal(validation.overlaps.length, 0, `Unexpected overlaps: ${JSON.stringify(validation.overlaps)}`);
  assert.equal(validation.clippedTexts.length, 0, `Unexpected clipped text: ${JSON.stringify(validation.clippedTexts)}`);
});

test('Priority 1: sizeNodeForText wraps long text and expands shape dimensions', () => {
  const small = sizeNodeForText({ label: 'Short' });
  const big = sizeNodeForText({ label: 'This is a much longer concept explanation that must wrap cleanly across multiple lines' });
  assert.ok(big.lines.length >= 2);
  assert.ok(big.h > small.h);
});

test('Priority 2: validateWhiteboard detects overlaps, clipped text, and arrows crossing shapes', () => {
  const overlapping = [
    { id: 'a', type: 'rect', x: 50, y: 50, w: 120, h: 60 },
    { id: 'b', type: 'rect', x: 80, y: 60, w: 120, h: 60 },
    { id: 'p', type: 'rect', groupId: 'g1', x: 300, y: 50, w: 50, h: 30 },
    { id: 't', type: 'text', groupId: 'g1', x: 305, y: 55, text: 'Way too long text for a tiny 50px box', fontSize: 16 },
    { id: 'blk', type: 'rect', x: 180, y: 200, w: 100, h: 60 },
    { id: 'arr', type: 'arrow', x1: 80, y1: 230, x2: 380, y2: 230 }
  ];
  const res = validateWhiteboard(overlapping);
  assert.equal(res.valid, false);
  assert.ok(res.overlaps.length >= 1);
  assert.ok(res.clippedTexts.length >= 1);
  assert.ok(res.edgeCrossings.length >= 1);
});

test('Priority 3: LaTeX, templates, Mermaid import, and charts generate valid renderable elements', () => {
  const latex = renderLatexToSvg('\\sum_{n=0}^{\\infty} x^n = \\frac{1}{1-x}');
  assert.ok(latex.svg.includes('<svg'));
  assert.ok(latex.width > 20 && latex.height > 15);

  for (const tpl of ['sequence', 'mindmap', 'neural_network', 'packet']) {
    const els = generateTemplateElements(tpl, {});
    assert.ok(els.length >= 4, `Template ${tpl} produced too few elements`);
  }

  const mmFlow = importMermaidToElements('flowchart LR\n  subgraph Core\n    A[Input] -->|FFT| B{Valid?}\n  end\n  B -.->|Yes| C[(DB)]');
  assert.ok(mmFlow.some((e) => e.type === 'container' && e.title === 'Core'));
  assert.ok(mmFlow.some((e) => e.type === 'diamond'));
  assert.ok(mmFlow.some((e) => e.type === 'cylinder'));

  const mmSeq = importMermaidToElements('sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi');
  assert.ok(mmSeq.some((e) => e.type === 'arrow' && e.dashed));

  const mmMap = importMermaidToElements('mindmap\n  root((Signals))\n    Fourier\n      DFT\n    Laplace');
  assert.ok(mmMap.some((e) => e.type === 'ellipse'));

  const fn = compileMathExpression('exp(-0.2*x) * cos(x)');
  assert.ok(Math.abs(fn(0) - 1) < 1e-6);

  const chart = buildChartElement({ title: 'Wave', equations: ['sin(x)'], xMin: 0, xMax: 6.28 });
  assert.equal(chart.type, 'chart');
  assert.ok(chart.series[0].points.length > 50);

  const png = renderWhiteboardToPng([chart, ...mmFlow]);
  assert.equal(png.pngBuffer.subarray(0, 4).toString('hex'), '89504e47');
});

test('Image validation rejects invalid payloads and stores valid PNG base64', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notesketch-assets-'));
  try {
    await assert.rejects(
      () => storeImageFromInput({ dataUrl: 'data:text/plain;base64,SGVsbG8=' }, tmpDir),
      /Unsupported or invalid image/
    );
    const pngB64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const saved = await storeImageFromInput({ dataUrl: pngB64 }, tmpDir);
    assert.equal(saved.mime, 'image/png');
    assert.ok(fs.existsSync(path.join(tmpDir, saved.filename)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TOON serialization normalizes elements, round-trips, and strips base64 HTML bombs', async () => {
  const sampleHtml = '<p>Hi</p><img src="data:image/png;base64,' + 'A'.repeat(250) + '" />';
  const sanitized = sanitizeHtmlForLlm(sampleHtml);
  assert.ok(!sanitized.includes('AAAA'));
  assert.ok(sanitized.includes('[inline-base64-image]'));

  const els = layoutDiagram({
    nodes: [{ id: 'a', label: 'Node A' }, { id: 'b', label: 'Node B' }],
    edges: [{ from: 'a', to: 'b', label: 'go' }]
  });
  const rows = normalizeElementsForToon(els);
  const toon = await encodeToon({ elements: rows });
  assert.ok(toon.includes('elements['));
  const decoded = await decodeToon(toon);
  assert.equal(decoded.elements.length, rows.length);
  assert.equal(decoded.elements[0].id, rows[0].id);
});
