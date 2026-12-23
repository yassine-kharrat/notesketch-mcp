#!/usr/bin/env node
const { encodingForModel } = require('js-tiktoken');
const { layoutDiagram } = require('../lib/layout.js');
const { renderWhiteboardToPng } = require('../lib/board-render.js');
const { encodeToon, sanitizeHtmlForLlm, normalizeElementsForToon } = require('../lib/toon.js');

const enc = encodingForModel('gpt-4o'); // o200k_base BPE
const clEnc = encodingForModel('gpt-4'); // cl100k_base BPE

function countTokens(str) {
  return clEnc.encode(String(str || '')).length;
}

function estimateVisionTokens(width, height) {
  // Anthropic vision formula: ~ (w * h) / 750 after scaling long edge <= 1568
  const scaleA = Math.max(width, height) > 1568 ? 1568 / Math.max(width, height) : 1;
  const aw = Math.round(width * scaleA);
  const ah = Math.round(height * scaleA);
  const anthropicTokens = Math.ceil((aw * ah) / 750);

  // OpenAI high-detail tile formula: 85 + 170 * ceil(w/512) * ceil(h/512) after fitting 2048 & shortest side 768
  const s1 = Math.max(width, height) > 2048 ? 2048 / Math.max(width, height) : 1;
  let ow = Math.round(width * s1);
  let oh = Math.round(height * s1);
  const minSide = Math.min(ow, oh);
  if (minSide > 768) {
    const s2 = 768 / minSide;
    ow = Math.round(ow * s2);
    oh = Math.round(oh * s2);
  }
  const openaiHighTokens = 85 + 170 * (Math.ceil(ow / 512) * Math.ceil(oh / 512));
  return { width, height, pixels: width * height, anthropicTokens, openaiHighTokens };
}

function buildFixtureNote() {
  const elements = layoutDiagram({
    layout: 'LR',
    containers: [
      { id: 'idx', title: '1. Offline Indexing Pipeline', color: '#059669' },
      { id: 'online', title: '2. Online Query & Generation', color: '#2563eb' }
    ],
    nodes: [
      { id: 'docs', label: 'Course PDFs & Notes', shape: 'rect', container: 'idx', color: '#059669', step: 1 },
      { id: 'chunk', label: 'Chunking + Overlap', shape: 'rect', container: 'idx', color: '#059669', step: 1 },
      { id: 'emb_d', label: 'Embedding Model', shape: 'rect', container: 'idx', color: '#059669', step: 1 },
      { id: 'vdb', label: 'Vector DB (HNSW)', shape: 'cylinder', container: 'idx', color: '#059669', step: 2 },
      { id: 'user', label: 'Student Query', shape: 'actor', container: 'online', color: '#2563eb', step: 3 },
      { id: 'emb_q', label: 'Embed Query', shape: 'rect', container: 'online', color: '#2563eb', step: 3 },
      { id: 'ret', label: 'Top-K Search', shape: 'diamond', container: 'online', color: '#7c3aed', step: 4 },
      { id: 'prompt', label: 'Augmented Prompt + Context', shape: 'rect', container: 'online', color: '#2563eb', step: 5 },
      { id: 'llm', label: 'LLM Generator', shape: 'cloud', container: 'online', color: '#e11d48', step: 6 }
    ],
    edges: [
      { from: 'docs', to: 'chunk', label: 'split', step: 1 },
      { from: 'chunk', to: 'emb_d', label: 'encode', step: 1 },
      { from: 'emb_d', to: 'vdb', label: 'upsert', animate: true, step: 2 },
      { from: 'user', to: 'emb_q', label: 'question', animate: true, step: 3 },
      { from: 'emb_q', to: 'ret', label: 'q vector', animate: true, step: 4 },
      { from: 'ret', to: 'vdb', label: 'Top-K', bidirectional: true, dashed: true, animate: true, step: 4 },
      { from: 'ret', to: 'prompt', label: 'chunks', animate: true, step: 5 },
      { from: 'prompt', to: 'llm', label: 'generate', animate: true, step: 6 },
      { from: 'llm', to: 'user', label: 'cited answer', dashed: true, animate: true, step: 6 }
    ]
  });

  const html = [
    '<h1>RAG (Retrieval-Augmented Generation)</h1>',
    '<p><strong>RAG</strong> grounds an LLM in <mark data-hl="yellow">external, up-to-date knowledge</mark> at query time instead of relying solely on static weights.</p>',
    '<ul>',
    '<li><strong>Chunking:</strong> Split PDFs into overlapping 300-500 token windows.</li>',
    '<li><strong>Embeddings:</strong> Map each chunk into a dense vector <mark data-hl="green">v in R^d</mark>.</li>',
    '<li><strong>Top-K Retrieval:</strong> Fetch similar chunks via <mark data-hl="blue">cosine similarity</mark> and inject into prompt for <mark data-hl="pink">verifiable citations</mark>.</li>',
    '</ul>'
  ].join('');

  const plainText = 'RAG (Retrieval-Augmented Generation)\nRAG grounds an LLM in external, up-to-date knowledge at query time instead of relying solely on static weights.\nChunking: Split PDFs into overlapping 300-500 token windows.\nEmbeddings: Map each chunk into a dense vector v in R^d.\nTop-K Retrieval: Fetch similar chunks via cosine similarity and inject into prompt for verifiable citations.';

  return {
    id: 'note_rag_bench',
    title: 'RAG Architecture — Study Demo',
    course: 'AI Systems',
    mode: 'split',
    updatedAt: '2026-12-23T16:26:46.465Z',
    plainText,
    documentHtml: html,
    highlights: [
      { color: 'yellow', text: 'external, up-to-date knowledge' },
      { color: 'green', text: 'v in R^d' },
      { color: 'blue', text: 'cosine similarity' },
      { color: 'pink', text: 'verifiable citations' }
    ],
    slides: [],
    quizzes: [
      { id: 'q1', type: 'mcq', question: 'Why chunk overlap?', answer: 'Preserve boundary context', mastery: 1, attempts: 1 },
      { id: 'q2', type: 'flashcard', question: 'RAG vs Fine-tuning?', answer: 'Freshness & citations without retraining', mastery: 2, attempts: 2 }
    ],
    whiteboard: { viewport: { x: 0, y: 0, zoom: 1 }, elements }
  };
}

async function run() {
  const note = buildFixtureNote();

  // --- 1. Ablation on read_note (separating every contribution) ---
  const step0Pretty = JSON.stringify({
    id: note.id, title: note.title, course: note.course, mode: note.mode, updatedAt: note.updatedAt,
    plainText: note.plainText, documentHtml: note.documentHtml, highlights: note.highlights,
    slides: note.slides, quizzes: note.quizzes, whiteboard: note.whiteboard
  }, null, 2);

  const step1Compact = JSON.stringify(JSON.parse(step0Pretty));

  const step2NoDupTextObj = {
    id: note.id, title: note.title, course: note.course, mode: note.mode, updatedAt: note.updatedAt,
    documentHtml: sanitizeHtmlForLlm(note.documentHtml),
    highlights: note.highlights, slides: note.slides, quizzes: note.quizzes, whiteboard: note.whiteboard
  };
  const step2NoDupText = JSON.stringify(step2NoDupTextObj);

  const normRows = normalizeElementsForToon(note.whiteboard.elements);
  const step3NormalizedJsonObj = {
    id: note.id, title: note.title, course: note.course, mode: note.mode, updatedAt: note.updatedAt,
    counts: { highlights: note.highlights.length, slides: 0, quizzes: note.quizzes.length, wbElements: note.whiteboard.elements.length },
    documentHtml: sanitizeHtmlForLlm(note.documentHtml),
    whiteboardElements: normRows
  };
  const step3NormalizedCompactJson = JSON.stringify(step3NormalizedJsonObj);
  const step4Toon = await encodeToon(step3NormalizedJsonObj);

  const step5NotesOnlyJson = JSON.stringify({
    id: note.id, title: note.title, course: note.course, mode: note.mode, updatedAt: note.updatedAt,
    counts: step3NormalizedJsonObj.counts,
    documentHtml: sanitizeHtmlForLlm(note.documentHtml)
  });
  const step5NotesOnlyToon = await encodeToon({
    id: note.id, title: note.title, course: note.course, mode: note.mode, updatedAt: note.updatedAt,
    counts: step3NormalizedJsonObj.counts,
    documentHtml: sanitizeHtmlForLlm(note.documentHtml)
  });

  // Also test heterogeneous raw whiteboard in TOON vs Compact JSON (proving why TOON is NOT used on raw elements)
  const rawWbCompact = JSON.stringify(note.whiteboard.elements);
  const rawWbToon = await encodeToon(note.whiteboard.elements);

  // Also test uniform list_notes (4 notes)
  const listSample = {
    activeNoteId: note.id,
    notes: [
      { id: note.id, title: note.title, course: note.course, mode: 'split', updatedAt: note.updatedAt, highlights: 4, slides: 0, quizzes: 2, wbElements: 47 },
      { id: 'note_2', title: 'TCP 3-Way Handshake', course: 'Networks', mode: 'whiteboard', updatedAt: note.updatedAt, highlights: 2, slides: 5, quizzes: 3, wbElements: 18 },
      { id: 'note_3', title: 'Fourier Transform Notes', course: 'Signals', mode: 'notes', updatedAt: note.updatedAt, highlights: 6, slides: 12, quizzes: 4, wbElements: 9 },
      { id: 'note_4', title: 'Welcome — Study Notebook', course: 'IMT Atlantique', mode: 'notes', updatedAt: note.updatedAt, highlights: 1, slides: 0, quizzes: 0, wbElements: 5 }
    ]
  };
  const listPretty = JSON.stringify(listSample, null, 2);
  const listCompact = JSON.stringify(listSample);
  const listToon = await encodeToon(listSample);

  // --- 2. Real Vision Image Token Cost (based on pixel dimensions, not base64 length) ---
  const hiResPng = renderWhiteboardToPng(note.whiteboard.elements, { highRes: true });
  const optPng = renderWhiteboardToPng(note.whiteboard.elements, { highRes: false });
  const hiVision = estimateVisionTokens(hiResPng.width, hiResPng.height);
  const optVision = estimateVisionTokens(optPng.width, optPng.height);

  // --- 3. Real BPE tokens for tools/list ---
  const { spawn } = require('node:child_process');
  const path = require('node:path');
  const mcp = spawn(process.execPath, [path.join(__dirname, '..', 'mcp-server.js')], { stdio: ['pipe', 'pipe', 'pipe'] });
  const toolsListRes = await new Promise((resolve) => {
    let b = '';
    mcp.stdout.on('data', (d) => {
      b += d.toString();
      const lines = b.split('\n').filter(Boolean);
      for (const line of lines) {
        const msg = JSON.parse(line);
        if (msg.id === 2) {
          mcp.kill();
          resolve(msg.result);
        }
      }
    });
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tok', version: '1' } } }) + '\n');
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
  });
  const toolsCompact = JSON.stringify(toolsListRes);

  const ablation = [
    { stage: '0. Pretty JSON (raw, incl. plainText)', chars: step0Pretty.length, bpeTokens: countTokens(step0Pretty) },
    { stage: '1. Compact JSON (drop indentation)', chars: step1Compact.length, bpeTokens: countTokens(step1Compact) },
    { stage: '2. + Drop duplicate plainText', chars: step2NoDupText.length, bpeTokens: countTokens(step2NoDupText) },
    { stage: '3. + Normalize WB to flat table (Compact JSON)', chars: step3NormalizedCompactJson.length, bpeTokens: countTokens(step3NormalizedCompactJson) },
    { stage: '4. + TOON on normalized payload (default read_note)', chars: step4Toon.length, bpeTokens: countTokens(step4Toon) },
    { stage: '5. + Scoped read (sections=["notes"], TOON)', chars: step5NotesOnlyToon.length, bpeTokens: countTokens(step5NotesOnlyToon) }
  ];

  const baseTok = ablation[0].bpeTokens;
  console.log('\n=== read_note Token Ablation (js-tiktoken cl100k_base BPE) ===');
  ablation.forEach((row, idx) => {
    const prevTok = idx === 0 ? row.bpeTokens : ablation[idx - 1].bpeTokens;
    const stepDelta = idx === 0 ? 'baseline' : `${Math.round(((row.bpeTokens - prevTok) / prevTok) * 100)}% vs prev`;
    const totalDelta = idx === 0 ? 'baseline' : `${Math.round(((row.bpeTokens - baseTok) / baseTok) * 100)}% total`;
    console.log(`${row.stage.padEnd(52)} | ${String(row.bpeTokens).padStart(5)} tok | ${stepDelta.padStart(14)} | ${totalDelta}`);
  });

  console.log('\n=== Where TOON Wins vs Loses (Real BPE Tokens) ===');
  console.log(`list_notes (uniform) -> Pretty: ${countTokens(listPretty)} tok, Compact: ${countTokens(listCompact)} tok, TOON: ${countTokens(listToon)} tok (${Math.round(((countTokens(listToon) - countTokens(listCompact)) / countTokens(listCompact)) * 100)}% vs Compact)`);
  console.log(`raw heterogeneous WB -> Compact: ${countTokens(rawWbCompact)} tok, TOON: ${countTokens(rawWbToon)} tok (+${Math.round(((countTokens(rawWbToon) - countTokens(rawWbCompact)) / countTokens(rawWbCompact)) * 100)}% worse in TOON)`);
  console.log(`notes-only scoped    -> Compact JSON: ${countTokens(step5NotesOnlyJson)} tok, TOON: ${countTokens(step5NotesOnlyToon)} tok`);
  console.log(`tools/list (19 tools)-> Compact JSON: ${countTokens(toolsCompact)} tok (${enc.encode(toolsCompact).length} o200k_base tok)`);

  console.log('\n=== Vision Token Cost (Pixel-Based, Not Base64 Length) ===');
  console.log(`HighRes PNG (${hiVision.width}x${hiVision.height}, ${hiVision.pixels} px): Anthropic ~${hiVision.anthropicTokens} tok | OpenAI high ~${hiVision.openaiHighTokens} tok`);
  console.log(`Default PNG (${optVision.width}x${optVision.height}, ${optVision.pixels} px): Anthropic ~${optVision.anthropicTokens} tok | OpenAI high ~${optVision.openaiHighTokens} tok`);
  console.log(`Pixel reduction: ${Math.round(((optVision.pixels - hiVision.pixels) / hiVision.pixels) * 100)}% | Anthropic vision token reduction: ${Math.round(((optVision.anthropicTokens - hiVision.anthropicTokens) / hiVision.anthropicTokens) * 100)}%`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
