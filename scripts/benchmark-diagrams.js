#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { encodingForModel } = require('js-tiktoken');

const { layoutDiagram, validateWhiteboard, getElementBounds, genId, hexToRgba } = require('../lib/layout.js');
const { renderWhiteboardToPng } = require('../lib/board-render.js');
const { encodeToon, normalizeElementsForToon } = require('../lib/toon.js');

const clEnc = encodingForModel('gpt-4');
const tok = (s) => clEnc.encode(String(s || '')).length;

// 20 fixed diagram requests spanning easy -> nasty (cycles, containers, long labels, dense meshes)
const TASKS = [
  {
    id: 'D01_linear_3', difficulty: 'easy',
    spec: {
      layout: 'LR',
      nodes: [{ id: 'a', label: 'Input' }, { id: 'b', label: 'Process' }, { id: 'c', label: 'Output' }],
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }]
    }
  },
  {
    id: 'D02_binary_branch', difficulty: 'easy',
    spec: {
      layout: 'TB',
      nodes: [{ id: 'q', label: 'Cache Hit?', shape: 'diamond' }, { id: 'h', label: 'Return Cached' }, { id: 'm', label: 'Query DB', shape: 'cylinder' }],
      edges: [{ from: 'q', to: 'h', label: 'yes' }, { from: 'q', to: 'm', label: 'no' }]
    }
  },
  {
    id: 'D03_feedback_cycle', difficulty: 'medium',
    spec: {
      layout: 'LR',
      nodes: [{ id: 's', label: 'State' }, { id: 'c', label: 'Controller' }, { id: 'p', label: 'Plant' }, { id: 'y', label: 'Sensor' }],
      edges: [{ from: 's', to: 'c' }, { from: 'c', to: 'p', label: 'u(t)' }, { from: 'p', to: 'y', label: 'y(t)' }, { from: 'y', to: 's', label: 'feedback', dashed: true }]
    }
  },
  {
    id: 'D04_self_loop_fsm', difficulty: 'medium',
    spec: {
      layout: 'LR',
      nodes: [{ id: 'idle', label: 'IDLE', shape: 'ellipse' }, { id: 'run', label: 'RUNNING', shape: 'ellipse' }, { id: 'err', label: 'ERROR', shape: 'diamond' }],
      edges: [{ from: 'idle', to: 'run', label: 'start' }, { from: 'run', to: 'run', label: 'tick' }, { from: 'run', to: 'err', label: 'fault' }, { from: 'err', to: 'idle', label: 'reset', dashed: true }]
    }
  },
  {
    id: 'D05_fanout_fanin', difficulty: 'medium',
    spec: {
      layout: 'TB',
      nodes: [{ id: 'in', label: 'Gateway' }, { id: 's1', label: 'Auth' }, { id: 's2', label: 'Billing' }, { id: 's3', label: 'Search' }, { id: 'agg', label: 'Aggregator' }],
      edges: [{ from: 'in', to: 's1' }, { from: 'in', to: 's2' }, { from: 'in', to: 's3' }, { from: 's1', to: 'agg' }, { from: 's2', to: 'agg' }, { from: 's3', to: 'agg' }]
    }
  },
  {
    id: 'D06_two_containers', difficulty: 'medium',
    spec: {
      layout: 'LR',
      containers: [{ id: 'edge', title: 'Edge Tier' }, { id: 'core', title: 'Core Tier' }],
      nodes: [
        { id: 'u', label: 'Client', shape: 'actor' },
        { id: 'lb', label: 'Load Balancer', container: 'edge' },
        { id: 'api', label: 'API Service', container: 'core' },
        { id: 'db', label: 'Postgres', shape: 'cylinder', container: 'core' }
      ],
      edges: [{ from: 'u', to: 'lb', label: 'TLS' }, { from: 'lb', to: 'api' }, { from: 'api', to: 'db', bidirectional: true }]
    }
  },
  {
    id: 'D07_three_tier_containers', difficulty: 'hard',
    spec: {
      layout: 'TB',
      containers: [{ id: 'c1', title: 'Presentation' }, { id: 'c2', title: 'Application' }, { id: 'c3', title: 'Storage' }],
      nodes: [
        { id: 'web', label: 'Browser SPA', container: 'c1' },
        { id: 'mob', label: 'Mobile App', container: 'c1' },
        { id: 'gw', label: 'API Gateway', container: 'c2' },
        { id: 'wrk', label: 'Worker Queue', container: 'c2' },
        { id: 'pg', label: 'Primary DB', shape: 'cylinder', container: 'c3' },
        { id: 's3', label: 'Object Store', shape: 'cloud', container: 'c3' }
      ],
      edges: [{ from: 'web', to: 'gw' }, { from: 'mob', to: 'gw' }, { from: 'gw', to: 'wrk' }, { from: 'gw', to: 'pg' }, { from: 'wrk', to: 's3' }]
    }
  },
  {
    id: 'D08_long_wrapping_labels', difficulty: 'hard',
    spec: {
      layout: 'TB',
      nodes: [
        { id: 'n1', label: 'Ingest multi-page PDF lecture slides and extract clean UTF-8 text blocks' },
        { id: 'n2', label: 'Split paragraphs into 400-token overlapping chunks with metadata tags' },
        { id: 'n3', label: 'Is cosine similarity above threshold 0.78?', shape: 'diamond' },
        { id: 'n4', label: 'Synthesize grounded answer with inline page citations and highlights' }
      ],
      edges: [{ from: 'n1', to: 'n2' }, { from: 'n2', to: 'n3' }, { from: 'n3', to: 'n4', label: 'pass' }]
    }
  },
  {
    id: 'D09_dense_10_node_mesh', difficulty: 'nasty',
    spec: {
      layout: 'LR',
      nodes: Array.from({ length: 10 }, (_, i) => ({ id: `m${i}`, label: `Node ${i}` })),
      edges: [
        { from: 'm0', to: 'm1' }, { from: 'm0', to: 'm2' }, { from: 'm1', to: 'm3' }, { from: 'm1', to: 'm4' },
        { from: 'm2', to: 'm4' }, { from: 'm2', to: 'm5' }, { from: 'm3', to: 'm6' }, { from: 'm4', to: 'm7' },
        { from: 'm5', to: 'm8' }, { from: 'm6', to: 'm9' }, { from: 'm7', to: 'm9' }, { from: 'm8', to: 'm9' },
        { from: 'm7', to: 'm1', dashed: true, label: 'retry' }
      ]
    }
  },
  {
    id: 'D10_skip_connection_dag', difficulty: 'hard',
    spec: {
      layout: 'LR',
      nodes: [
        { id: 'x', label: 'Input x' }, { id: 'l1', label: 'Conv1 + ReLU' }, { id: 'l2', label: 'Conv2 + Norm' },
        { id: 'add', label: 'Residual Add', shape: 'ellipse' }, { id: 'head', label: 'Linear Head' }
      ],
      edges: [
        { from: 'x', to: 'l1' }, { from: 'l1', to: 'l2' }, { from: 'l2', to: 'add' },
        { from: 'x', to: 'add', label: 'skip', dashed: true }, { from: 'add', to: 'head' }
      ]
    }
  },
  {
    id: 'D11_table_and_shapes', difficulty: 'medium',
    spec: {
      layout: 'LR',
      nodes: [
        { id: 'pkt', label: 'Incoming Packet', shape: 'rect' },
        { id: 'rt', label: 'Routing Table', shape: 'table', headers: ['CIDR', 'Next Hop'], rows: [['10.0.0.0/8', 'eth0'], ['0.0.0.0/0', 'wan0']] },
        { id: 'wan', label: 'Internet Cloud', shape: 'cloud' }
      ],
      edges: [{ from: 'pkt', to: 'rt', label: 'lookup' }, { from: 'rt', to: 'wan', label: 'forward' }]
    }
  },
  {
    id: 'D12_mixed_shapes_auth', difficulty: 'medium',
    spec: {
      layout: 'TB',
      nodes: [
        { id: 'u', label: 'Student', shape: 'actor' },
        { id: 'idp', label: 'OAuth Provider', shape: 'cloud' },
        { id: 'chk', label: 'JWT Valid?', shape: 'diamond' },
        { id: 'db', label: 'Session Store', shape: 'cylinder' }
      ],
      edges: [{ from: 'u', to: 'idp', label: 'login' }, { from: 'idp', to: 'chk', label: 'token' }, { from: 'chk', to: 'db', label: 'store' }]
    }
  },
  {
    id: 'D13_bidirectional_labeled', difficulty: 'medium',
    spec: {
      layout: 'LR',
      nodes: [{ id: 'a', label: 'Client' }, { id: 'b', label: 'Broker' }, { id: 'c', label: 'Worker' }],
      edges: [
        { from: 'a', to: 'b', label: 'pub/sub', bidirectional: true },
        { from: 'b', to: 'c', label: 'dispatch', bidirectional: true, dashed: true }
      ]
    }
  },
  {
    id: 'D14_multi_cycle_fsm', difficulty: 'nasty',
    spec: {
      layout: 'LR',
      nodes: [
        { id: 's0', label: 'SYN_SENT', shape: 'ellipse' },
        { id: 's1', label: 'ESTABLISHED', shape: 'ellipse' },
        { id: 's2', label: 'FIN_WAIT_1', shape: 'ellipse' },
        { id: 's3', label: 'TIME_WAIT', shape: 'ellipse' },
        { id: 's4', label: 'CLOSED', shape: 'rect' }
      ],
      edges: [
        { from: 's0', to: 's1', label: 'SYN-ACK' }, { from: 's1', to: 's2', label: 'FIN' },
        { from: 's2', to: 's3', label: 'ACK' }, { from: 's3', to: 's4', label: '2MSL' },
        { from: 's1', to: 's0', label: 'rst', dashed: true }, { from: 's2', to: 's1', label: 'reopen', dashed: true },
        { from: 's4', to: 's0', label: 'connect', dashed: true }
      ]
    }
  },
  {
    id: 'D15_rag_dual_containers', difficulty: 'nasty',
    spec: {
      layout: 'LR',
      containers: [{ id: 'idx', title: '1. Offline Indexing' }, { id: 'on', title: '2. Online Query' }],
      nodes: [
        { id: 'pdf', label: 'Course PDFs', container: 'idx' },
        { id: 'chk', label: 'Chunker', container: 'idx' },
        { id: 'vdb', label: 'Vector DB', shape: 'cylinder', container: 'idx' },
        { id: 'u', label: 'Student', shape: 'actor', container: 'on' },
        { id: 'ret', label: 'Top-K?', shape: 'diamond', container: 'on' },
        { id: 'llm', label: 'LLM', shape: 'cloud', container: 'on' }
      ],
      edges: [
        { from: 'pdf', to: 'chk' }, { from: 'chk', to: 'vdb' },
        { from: 'u', to: 'ret', label: 'query' }, { from: 'ret', to: 'vdb', bidirectional: true, dashed: true, label: 'k=5' },
        { from: 'ret', to: 'llm', label: 'context' }, { from: 'llm', to: 'u', dashed: true, label: 'answer' }
      ]
    }
  },
  {
    id: 'D16_tcp_handshake', difficulty: 'easy',
    spec: {
      layout: 'TB',
      nodes: [{ id: 'c', label: 'Client', shape: 'actor' }, { id: 's', label: 'Server' }],
      edges: [
        { from: 'c', to: 's', label: '1. SYN(seq=x)' },
        { from: 's', to: 'c', label: '2. SYN-ACK(x+1,y)', dashed: true },
        { from: 'c', to: 's', label: '3. ACK(y+1)' }
      ]
    }
  },
  {
    id: 'D17_compiler_pipeline', difficulty: 'medium',
    spec: {
      layout: 'LR',
      nodes: [
        { id: 'lex', label: 'Lexer' }, { id: 'par', label: 'Parser' }, { id: 'ast', label: 'AST' },
        { id: 'ir', label: 'SSA IR' }, { id: 'opt', label: 'Optimizer' }, { id: 'bin', label: 'Machine Code' }
      ],
      edges: [
        { from: 'lex', to: 'par' }, { from: 'par', to: 'ast' }, { from: 'ast', to: 'ir' },
        { from: 'ir', to: 'opt' }, { from: 'opt', to: 'opt', label: 'pass' }, { from: 'opt', to: 'bin' }
      ]
    }
  },
  {
    id: 'D18_mapreduce_shuffle', difficulty: 'nasty',
    spec: {
      layout: 'LR',
      nodes: [
        { id: 'm1', label: 'Map 1' }, { id: 'm2', label: 'Map 2' }, { id: 'm3', label: 'Map 3' },
        { id: 'r1', label: 'Reduce A' }, { id: 'r2', label: 'Reduce B' }, { id: 'out', label: 'HDFS Sink', shape: 'cylinder' }
      ],
      edges: [
        { from: 'm1', to: 'r1' }, { from: 'm1', to: 'r2' },
        { from: 'm2', to: 'r1' }, { from: 'm2', to: 'r2' },
        { from: 'm3', to: 'r1' }, { from: 'm3', to: 'r2' },
        { from: 'r1', to: 'out' }, { from: 'r2', to: 'out' }
      ]
    }
  },
  {
    id: 'D19_raft_cluster', difficulty: 'hard',
    spec: {
      layout: 'TB',
      containers: [{ id: 'cl', title: 'Raft Consensus Cluster' }],
      nodes: [
        { id: 'cli', label: 'Client', shape: 'actor' },
        { id: 'ldr', label: 'Leader', container: 'cl' },
        { id: 'f1', label: 'Follower 1', container: 'cl' },
        { id: 'f2', label: 'Follower 2', container: 'cl' },
        { id: 'wal', label: 'Replicated Log', shape: 'cylinder', container: 'cl' }
      ],
      edges: [
        { from: 'cli', to: 'ldr', label: 'write' }, { from: 'ldr', to: 'f1', label: 'AppendEntries' },
        { from: 'ldr', to: 'f2', label: 'AppendEntries' }, { from: 'ldr', to: 'wal', label: 'commit' }
      ]
    }
  },
  {
    id: 'D20_nasty_3containers_cycles', difficulty: 'nasty',
    spec: {
      layout: 'TB',
      containers: [
        { id: 'dmz', title: 'DMZ Subnet' },
        { id: 'app', title: 'Service Mesh' },
        { id: 'data', title: 'Persistence Tier' }
      ],
      nodes: [
        { id: 'ext', label: 'External User Traffic', shape: 'cloud' },
        { id: 'waf', label: 'WAF + Rate Limiter Inspection', shape: 'diamond', container: 'dmz' },
        { id: 'proxy', label: 'Reverse Proxy', container: 'dmz' },
        { id: 'auth', label: 'Auth Service', container: 'app' },
        { id: 'ord', label: 'Order Orchestrator', container: 'app' },
        { id: 'pay', label: 'Payment Retry Check', shape: 'diamond', container: 'app' },
        { id: 'pg', label: 'Orders DB', shape: 'cylinder', container: 'data' },
        { id: 'redis', label: 'Redis Cache', shape: 'cylinder', container: 'data' }
      ],
      edges: [
        { from: 'ext', to: 'waf' }, { from: 'waf', to: 'proxy', label: 'allow' },
        { from: 'proxy', to: 'auth' }, { from: 'proxy', to: 'ord' },
        { from: 'ord', to: 'pay' }, { from: 'pay', to: 'ord', label: 'backoff', dashed: true },
        { from: 'ord', to: 'pg', bidirectional: true }, { from: 'auth', to: 'redis', bidirectional: true },
        { from: 'pay', to: 'pg', label: 'ledger' }
      ]
    }
  }
];

/**
 * Baseline 1: Deterministic BFS-layered heuristic baseline (without Dagre or obstacle routing).
 * Computes approximate BFS layer coordinates, single-line heuristic box widths (capped at 220px),
 * and straight-line edge connections (no cycle detour waypoints or shape geometry inflation).
 */
function buildHeuristicBaselineElements(spec) {
  const nodes = spec.nodes || [];
  const edges = spec.edges || [];
  const isLR = spec.layout === 'LR' || spec.layout === 'horizontal';

  // Topological BFS layering (typical LLM heuristic when asked for raw x/y)
  const inDeg = new Map(nodes.map((n) => [n.id, 0]));
  const adj = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (e.from !== e.to && adj.has(e.from) && inDeg.has(e.to)) {
      adj.get(e.from).push(e.to);
      inDeg.set(e.to, inDeg.get(e.to) + 1);
    }
  }
  const layer = new Map();
  const queue = nodes.filter((n) => inDeg.get(n.id) === 0).map((n) => n.id);
  if (!queue.length && nodes.length) queue.push(nodes[0].id);
  for (const id of queue) layer.set(id, 0);

  let qi = 0;
  while (qi < queue.length) {
    const u = queue[qi++];
    const lu = layer.get(u) || 0;
    for (const v of adj.get(u) || []) {
      if (!layer.has(v)) {
        layer.set(v, lu + 1);
        queue.push(v);
      }
    }
  }
  for (const n of nodes) {
    if (!layer.has(n.id)) layer.set(n.id, 0);
  }

  const byLayer = new Map();
  for (const n of nodes) {
    const l = layer.get(n.id);
    if (!byLayer.has(l)) byLayer.set(l, []);
    byLayer.get(l).push(n);
  }

  const elements = [];
  const shapeMap = new Map();

  for (const [l, group] of byLayer.entries()) {
    group.forEach((n, idx) => {
      const label = String(n.label || n.id);
      const w = n.shape === 'table' ? 210 : Math.max(120, Math.min(220, Math.round(label.length * 7.8 + 26)));
      const h = n.shape === 'actor' ? 92 : n.shape === 'table' ? 110 : 58;
      const x = isLR ? 80 + l * 215 : 80 + idx * 200;
      const y = isLR ? 80 + idx * 105 : 80 + l * 115;

      const grp = genId('grp');
      const shape = {
        id: genId('el'),
        type: ['rect', 'ellipse', 'diamond', 'cylinder', 'cloud', 'actor', 'table'].includes(n.shape) ? n.shape : 'rect',
        groupId: grp,
        x, y, w, h,
        color: '#2563eb',
        fill: hexToRgba('#2563eb', 0.08),
        strokeWidth: 2,
        ...(n.headers ? { headers: n.headers } : {}),
        ...(n.rows ? { rows: n.rows } : {})
      };
      elements.push(shape);
      if (shape.type !== 'table') {
        elements.push({
          id: genId('el'),
          type: 'text',
          groupId: grp,
          x: x + 12,
          y: y + 18,
          text: label,
          color: '#1e293b',
          fontSize: 15
        });
      }
      shapeMap.set(n.id, shape);
    });
  }

  for (const e of edges) {
    const f = shapeMap.get(e.from);
    const t = shapeMap.get(e.to);
    if (!f || !t) continue;
    elements.push({
      id: genId('el'),
      type: 'arrow',
      x1: isLR ? f.x + f.w : f.x + f.w / 2,
      y1: isLR ? f.y + f.h / 2 : f.y + f.h,
      x2: isLR ? t.x : t.x + t.w / 2,
      y2: isLR ? t.y + t.h / 2 : t.y,
      color: '#475569',
      strokeWidth: 2,
      startBinding: { elementId: f.id, side: isLR ? 'right' : 'bottom' },
      endBinding: { elementId: t.id, side: isLR ? 'left' : 'top' }
    });
  }
  return elements;
}

// Automated repair pass for Mode 3 (simulates AI calling update_element after validate/render)
function repairDiagramIssues(elements) {
  let repairs = 0;
  let v = validateWhiteboard(elements);
  for (let pass = 0; pass < 3 && !v.valid; pass++) {
    for (const ov of v.overlaps) {
      const b = elements.find((e) => e.id === ov.elementB);
      if (!b) continue;
      const ba = getElementBounds(elements.find((e) => e.id === ov.elementA));
      const bb = getElementBounds(b);
      const dy = Math.round((ba.y + ba.h + 24) - bb.y);
      if (b.groupId) {
        elements.filter((e) => e.groupId === b.groupId).forEach((m) => { m.y += dy; });
      } else {
        b.y += dy;
      }
      repairs++;
    }
    for (const cl of v.clippedTexts) {
      const p = elements.find((e) => e.id === cl.parentId);
      if (p) {
        p.w = Math.max(p.w, cl.textBounds.w + 28);
        p.h = Math.max(p.h, cl.textBounds.h + 24);
        repairs++;
      }
    }
    for (const cr of v.edgeCrossings || []) {
      const conn = elements.find((e) => e.id === cr.connectorId);
      const blk = elements.find((e) => e.id === cr.shapeId);
      if (conn && blk) {
        const b = getElementBounds(blk);
        const detourY = Math.round(b.y - 26);
        conn.waypoints = [
          { x: Math.round(conn.x1), y: detourY },
          { x: Math.round(conn.x2), y: detourY }
        ];
        repairs++;
      }
    }
    v = validateWhiteboard(elements);
  }
  return { elements, validation: v, repairs };
}

async function runSuite(mode) {
  let passed = 0;
  let totalOverlaps = 0;
  let totalClipped = 0;
  let totalCrossings = 0;
  let totalToolCalls = 0;
  let totalTokens = 0;
  const failures = [];
  const t0 = performance.now();

  for (const task of TASKS) {
    let elements;
    let calls = 0;
    let tokensUsed = 0;

    if (mode === 'heuristic_baseline') {
      elements = buildHeuristicBaselineElements(task.spec);
      calls = 1;
      tokensUsed += tok(JSON.stringify(elements));
    } else if (mode === 'dagre') {
      elements = layoutDiagram(task.spec);
      calls = 1;
      tokensUsed += tok(JSON.stringify(task.spec)) + tok(await encodeToon({ elements: normalizeElementsForToon(elements) }));
    } else {
      elements = layoutDiagram(task.spec);
      calls = 1;
      tokensUsed += tok(JSON.stringify(task.spec)) + tok(await encodeToon({ elements: normalizeElementsForToon(elements) }));
      const v0 = validateWhiteboard(elements);
      if (!v0.valid) {
        const repaired = repairDiagramIssues(elements);
        elements = repaired.elements;
        calls += repaired.repairs;
        tokensUsed += repaired.repairs * 90;
      }
      const png = renderWhiteboardToPng(elements);
      calls += 1;
      tokensUsed += Math.ceil((png.width * png.height) / 750);
    }

    const v = validateWhiteboard(elements);
    totalOverlaps += v.overlaps.length;
    totalClipped += v.clippedTexts.length;
    totalCrossings += (v.edgeCrossings || []).length;
    totalToolCalls += calls;
    totalTokens += tokensUsed;
    if (v.valid) passed++;
    else failures.push({ id: task.id, difficulty: task.difficulty, overlaps: v.overlaps.length, clipped: v.clippedTexts.length, crossings: (v.edgeCrossings || []).length });
  }

  const ms = Math.round(performance.now() - t0);
  return {
    mode,
    tasks: TASKS.length,
    passed,
    passRate: `${Math.round((passed / TASKS.length) * 100)}%`,
    totalOverlaps,
    totalClipped,
    totalCrossings,
    avgToolCalls: +(totalToolCalls / TASKS.length).toFixed(2),
    avgTokens: Math.round(totalTokens / TASKS.length),
    totalMs: ms,
    failures
  };
}

async function generateFailureArtifacts() {
  const outDir = path.join(__dirname, '..', 'docs', 'failures');
  fs.mkdirSync(outDir, { recursive: true });

  // Failure Case 1: Heuristic baseline coords on long wrapping labels (D08) -> clipped text
  const f1Manual = buildHeuristicBaselineElements(TASKS.find((t) => t.id === 'D08_long_wrapping_labels').spec);
  fs.writeFileSync(path.join(outDir, 'failure_1_manual_clipping.png'), renderWhiteboardToPng(f1Manual).pngBuffer);

  // Fixed Case 1: Same D08 rendered with Dagre + sizeNodeForText wrapping
  const f1Fixed = layoutDiagram(TASKS.find((t) => t.id === 'D08_long_wrapping_labels').spec);
  fs.writeFileSync(path.join(outDir, 'failure_1_fixed_dagre.png'), renderWhiteboardToPng(f1Fixed).pngBuffer);

  // Failure Case 2: Dense multi-cycle FSM (D14)
  const f2Cycle = layoutDiagram(TASKS.find((t) => t.id === 'D14_multi_cycle_fsm').spec);
  fs.writeFileSync(path.join(outDir, 'failure_2_dense_edge_labels.png'), renderWhiteboardToPng(f2Cycle).pngBuffer);

  // Failure Case 3: Cross-container & cloud diagram (D20)
  const f3Cross = layoutDiagram(TASKS.find((t) => t.id === 'D20_nasty_3containers_cycles').spec);
  fs.writeFileSync(path.join(outDir, 'failure_3_cross_container.png'), renderWhiteboardToPng(f3Cross).pngBuffer);

  return outDir;
}

(async () => {
  const heuristic = await runSuite('heuristic_baseline');
  const dagre = await runSuite('dagre');
  const loop = await runSuite('dagre_plus_check');
  const failDir = await generateFailureArtifacts();

  console.log('\n=== 20-Task Diagram Benchmark (Easy -> Nasty, incl. Edge-Crossing Validator) ===');
  for (const r of [heuristic, dagre, loop]) {
    console.log(
      `${r.mode.padEnd(18)} | Pass: ${String(r.passed).padStart(2)}/${r.tasks} (${r.passRate.padStart(4)}) | Overlaps: ${String(r.totalOverlaps).padStart(2)} | Clipped: ${String(r.totalClipped).padStart(2)} | Crossings: ${String(r.totalCrossings).padStart(2)} | Avg Calls: ${String(r.avgToolCalls).padStart(4)} | Avg BPE+Vision Tok: ${String(r.avgTokens).padStart(5)} | Time: ${r.totalMs}ms`
    );
    if (r.failures.length) {
      console.log('   Failing tasks:', r.failures.map((f) => `${f.id}(ov=${f.overlaps},cl=${f.clipped},cr=${f.crossings})`).join(', '));
    }
  }
  console.log(`Failure analysis PNGs written to: ${failDir}`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
