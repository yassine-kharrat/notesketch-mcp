const { genId, hexToRgba, wrapText } = require('./layout.js');

function buildSequenceTemplate(spec = {}) {
  const participants = Array.isArray(spec.participants) && spec.participants.length
    ? spec.participants
    : ['Client', 'Server', 'Database'];
  const messages = Array.isArray(spec.messages) && spec.messages.length
    ? spec.messages
    : [
        { from: 'Client', to: 'Server', label: 'SYN / Request', step: 1, animate: true },
        { from: 'Server', to: 'Database', label: 'Query', step: 2 },
        { from: 'Database', to: 'Server', label: 'Rows', dashed: true, step: 3 },
        { from: 'Server', to: 'Client', label: '200 OK', dashed: true, step: 4, animate: true }
      ];

  const startX = Number.isFinite(spec.startX) ? spec.startX : 80;
  const startY = Number.isFinite(spec.startY) ? spec.startY : 70;
  const colGap = Number.isFinite(spec.colGap) ? spec.colGap : 210;
  const rowGap = Number.isFinite(spec.rowGap) ? spec.rowGap : 64;
  const boxW = 148;
  const boxH = 52;
  const lifelineBottom = startY + boxH + Math.max(2, messages.length) * rowGap + 48;

  const elements = [];
  const centerXMap = new Map();
  const palette = ['#2563eb', '#059669', '#7c3aed', '#e11d48', '#d97706'];

  participants.forEach((p, idx) => {
    const id = typeof p === 'string' ? p : String(p.id || p.label || `P${idx + 1}`);
    const label = typeof p === 'string' ? p : String(p.label || p.id || id);
    const isActor = typeof p === 'object' && p.shape === 'actor';
    const color = (typeof p === 'object' && p.color) || palette[idx % palette.length];
    const x = startX + idx * colGap;
    const cx = x + boxW / 2;
    centerXMap.set(id, cx);

    const grp = genId('grp');
    elements.push({
      id: genId('el'),
      type: isActor ? 'actor' : 'rect',
      groupId: grp,
      x,
      y: startY,
      w: boxW,
      h: isActor ? 82 : boxH,
      color,
      fill: hexToRgba(color, 0.09),
      strokeWidth: 2
    });
    elements.push({
      id: genId('el'),
      type: 'text',
      groupId: grp,
      x: Math.round(cx - (label.length * 8.2) / 2),
      y: isActor ? startY + 60 : startY + 17,
      text: label,
      color: '#1e293b',
      fontSize: 15
    });

    const lineStartY = startY + (isActor ? 84 : boxH);
    elements.push({
      id: genId('el'),
      type: 'line',
      x1: Math.round(cx),
      y1: lineStartY,
      x2: Math.round(cx),
      y2: lifelineBottom,
      color: '#94a3b8',
      strokeWidth: 1.6,
      dashed: true
    });
  });

  messages.forEach((msg, idx) => {
    const fromX = centerXMap.get(String(msg.from));
    const toX = centerXMap.get(String(msg.to));
    if (fromX === undefined || toX === undefined) return;
    const y = startY + 95 + idx * rowGap;
    const color = msg.color || '#1e293b';

    if (fromX === toX) {
      elements.push({
        id: genId('el'),
        type: 'arrow',
        x1: Math.round(fromX),
        y1: y - 10,
        x2: Math.round(fromX),
        y2: y + 18,
        waypoints: [
          { x: Math.round(fromX + 46), y: y - 10 },
          { x: Math.round(fromX + 46), y: y + 18 }
        ],
        color,
        strokeWidth: 2,
        ...(msg.dashed ? { dashed: true } : {}),
        ...(msg.step !== undefined ? { step: msg.step } : {}),
        ...(msg.animate ? { animate: true } : {})
      });
    } else {
      elements.push({
        id: genId('el'),
        type: 'arrow',
        x1: Math.round(fromX),
        y1: y,
        x2: Math.round(toX),
        y2: y,
        color,
        strokeWidth: 2.2,
        ...(msg.dashed ? { dashed: true } : {}),
        ...(msg.bidirectional ? { bidirectional: true } : {}),
        ...(msg.step !== undefined ? { step: msg.step } : {}),
        ...(msg.animate ? { animate: true } : {})
      });
    }

    if (msg.label) {
      const lx = Math.round((fromX + toX) / 2 - (String(msg.label).length * 7) / 2);
      elements.push({
        id: genId('el'),
        type: 'text',
        x: fromX === toX ? Math.round(fromX + 54) : lx,
        y: y - 22,
        text: String(msg.label),
        color,
        fontSize: 13.5,
        ...(msg.step !== undefined ? { step: msg.step } : {})
      });
    }
  });

  return elements;
}

function buildMindMapTemplate(spec = {}) {
  const rootLabel = String(spec.root || spec.title || 'Central Topic');
  const branches = Array.isArray(spec.branches) && spec.branches.length
    ? spec.branches
    : [
        { label: 'Core Concepts', children: ['Definitions', 'Properties'] },
        { label: 'Algorithms', children: ['Time Complexity', 'Examples'] },
        { label: 'Exam Pitfalls', children: ['Edge Cases', 'Proofs'] }
      ];

  const cx = Number.isFinite(spec.startX) ? spec.startX + 340 : 480;
  const cy = Number.isFinite(spec.startY) ? spec.startY + 220 : 300;
  const elements = [];
  const palette = ['#2563eb', '#059669', '#7c3aed', '#e11d48', '#d97706', '#0891b2'];

  const rootLines = wrapText(rootLabel, 20);
  const rootW = Math.max(170, Math.max(...rootLines.map((l) => l.length)) * 9 + 38);
  const rootH = Math.max(70, rootLines.length * 22 + 28);
  const rootGrp = genId('grp');
  const rootEl = {
    id: genId('el'),
    type: 'ellipse',
    groupId: rootGrp,
    x: Math.round(cx - rootW / 2),
    y: Math.round(cy - rootH / 2),
    w: rootW,
    h: rootH,
    color: '#1e293b',
    fill: 'rgba(30, 41, 59, 0.09)',
    strokeWidth: 2.5
  };
  elements.push(rootEl, {
    id: genId('el'),
    type: 'text',
    groupId: rootGrp,
    x: Math.round(rootEl.x + 18),
    y: Math.round(rootEl.y + (rootH - rootLines.length * 20) / 2),
    text: rootLines.join('\n'),
    color: '#1e293b',
    fontSize: 16
  });

  const branchRadius = 250;
  const childRadius = 175;
  branches.forEach((b, i) => {
    const angle = (i / branches.length) * Math.PI * 2 - Math.PI / 2;
    const bx = cx + Math.cos(angle) * branchRadius;
    const by = cy + Math.sin(angle) * branchRadius;
    const color = b.color || palette[i % palette.length];
    const bLabel = String(b.label || `Branch ${i + 1}`);
    const bLines = wrapText(bLabel, 18);
    const bw = Math.max(136, Math.max(...bLines.map((l) => l.length)) * 8.5 + 32);
    const bh = Math.max(52, bLines.length * 20 + 22);

    const bGrp = genId('grp');
    const bEl = {
      id: genId('el'),
      type: 'rect',
      groupId: bGrp,
      x: Math.round(bx - bw / 2),
      y: Math.round(by - bh / 2),
      w: bw,
      h: bh,
      color,
      fill: hexToRgba(color, 0.1),
      strokeWidth: 2
    };
    elements.push(bEl, {
      id: genId('el'),
      type: 'text',
      groupId: bGrp,
      x: Math.round(bEl.x + 14),
      y: Math.round(bEl.y + (bh - bLines.length * 19) / 2),
      text: bLines.join('\n'),
      color: '#1e293b',
      fontSize: 14.5
    });
    elements.push({
      id: genId('el'),
      type: 'line',
      x1: cx,
      y1: cy,
      x2: Math.round(bx),
      y2: Math.round(by),
      color,
      strokeWidth: 2.2,
      startBinding: { elementId: rootEl.id, side: 'auto' },
      endBinding: { elementId: bEl.id, side: 'auto' }
    });

    const children = Array.isArray(b.children) ? b.children : [];
    const spread = Math.min(0.95, 0.38 * Math.max(1, children.length - 1));
    children.forEach((ch, ci) => {
      const cLabel = typeof ch === 'string' ? ch : String(ch.label || '');
      const offsetAngle = children.length === 1 ? 0 : -spread / 2 + (ci / (children.length - 1)) * spread;
      const ca = angle + offsetAngle;
      const chx = bx + Math.cos(ca) * childRadius;
      const chy = by + Math.sin(ca) * childRadius;
      const cw = Math.max(116, cLabel.length * 8 + 26);
      const chh = 40;
      const cGrp = genId('grp');
      const cEl = {
        id: genId('el'),
        type: 'rect',
        groupId: cGrp,
        x: Math.round(chx - cw / 2),
        y: Math.round(chy - chh / 2),
        w: cw,
        h: chh,
        color,
        fill: hexToRgba(color, 0.05),
        strokeWidth: 1.5,
        dashed: true
      };
      elements.push(cEl, {
        id: genId('el'),
        type: 'text',
        groupId: cGrp,
        x: Math.round(cEl.x + 12),
        y: Math.round(cEl.y + 11),
        text: cLabel,
        color: '#334155',
        fontSize: 13.5
      });
      elements.push({
        id: genId('el'),
        type: 'line',
        x1: Math.round(bx),
        y1: Math.round(by),
        x2: Math.round(chx),
        y2: Math.round(chy),
        color,
        strokeWidth: 1.6,
        dashed: true,
        startBinding: { elementId: bEl.id, side: 'auto' },
        endBinding: { elementId: cEl.id, side: 'auto' }
      });
    });
  });

  return elements;
}

function buildNeuralNetworkTemplate(spec = {}) {
  const layers = Array.isArray(spec.layers) && spec.layers.length
    ? spec.layers
    : [
        { name: 'Input', size: 3, color: '#2563eb' },
        { name: 'Hidden 1', size: 4, color: '#7c3aed' },
        { name: 'Hidden 2', size: 4, color: '#059669' },
        { name: 'Output', size: 2, color: '#e11d48' }
      ];

  const startX = Number.isFinite(spec.startX) ? spec.startX : 90;
  const startY = Number.isFinite(spec.startY) ? spec.startY : 90;
  const layerGap = Number.isFinite(spec.layerGap) ? spec.layerGap : 185;
  const nodeGap = 62;
  const maxNodes = Math.max(...layers.map((l) => Math.min(8, Number(l.size) || 3)), 1);
  const maxHeight = maxNodes * nodeGap + 60;

  const elements = [];
  const layerNeurons = [];

  layers.forEach((layer, li) => {
    const count = Math.min(8, Math.max(1, Number(layer.size) || 3));
    const color = layer.color || '#2563eb';
    const lx = startX + li * layerGap;
    const stackH = count * nodeGap;
    const topY = startY + (maxHeight - stackH) / 2;

    elements.push({
      id: genId('cnt'),
      type: 'container',
      x: lx - 28,
      y: startY - 12,
      w: 100,
      h: maxHeight + 24,
      title: String(layer.name || `Layer ${li + 1}`),
      color,
      fill: hexToRgba(color, 0.05),
      dashed: true,
      strokeWidth: 1.5
    });

    const neurons = [];
    for (let ni = 0; ni < count; ni++) {
      const ny = Math.round(topY + ni * nodeGap + 18);
      const nEl = {
        id: genId('el'),
        type: 'ellipse',
        x: lx,
        y: ny,
        w: 44,
        h: 44,
        color,
        fill: hexToRgba(color, 0.16),
        strokeWidth: 2
      };
      elements.push(nEl);
      neurons.push(nEl);
    }
    layerNeurons.push(neurons);
  });

  for (let li = 0; li < layerNeurons.length - 1; li++) {
    const fromLayer = layerNeurons[li];
    const toLayer = layerNeurons[li + 1];
    for (const f of fromLayer) {
      for (const t of toLayer) {
        elements.push({
          id: genId('el'),
          type: 'arrow',
          x1: f.x + f.w,
          y1: f.y + f.h / 2,
          x2: t.x,
          y2: t.y + t.h / 2,
          color: '#64748b',
          strokeWidth: 1.3,
          startBinding: { elementId: f.id, side: 'right' },
          endBinding: { elementId: t.id, side: 'left' }
        });
      }
    }
  }

  return elements;
}

function buildPacketTemplate(spec = {}) {
  const title = String(spec.title || 'IPv4 / Custom Packet Header Layout');
  const bitsPerRow = Number.isFinite(spec.bitsPerRow) ? spec.bitsPerRow : 32;
  const fields = Array.isArray(spec.fields) && spec.fields.length
    ? spec.fields
    : [
        { name: 'Version (4)', bits: 4, color: '#2563eb' },
        { name: 'IHL (4)', bits: 4, color: '#2563eb' },
        { name: 'DSCP / ECN (8)', bits: 8, color: '#059669' },
        { name: 'Total Length (16)', bits: 16, color: '#7c3aed' },
        { name: 'Identification (16)', bits: 16, color: '#0891b2' },
        { name: 'Flags (3)', bits: 3, color: '#d97706' },
        { name: 'Fragment Offset (13)', bits: 13, color: '#d97706' },
        { name: 'TTL (8)', bits: 8, color: '#e11d48' },
        { name: 'Protocol (8)', bits: 8, color: '#059669' },
        { name: 'Header Checksum (16)', bits: 16, color: '#64748b' },
        { name: 'Source IP Address (32)', bits: 32, color: '#2563eb' },
        { name: 'Destination IP Address (32)', bits: 32, color: '#2563eb' }
      ];

  const startX = Number.isFinite(spec.startX) ? spec.startX : 80;
  const startY = Number.isFinite(spec.startY) ? spec.startY : 80;
  const totalWidth = Number.isFinite(spec.width) ? spec.width : 768;
  const rowH = 48;
  const bitW = totalWidth / bitsPerRow;

  const elements = [
    {
      id: genId('el'),
      type: 'text',
      x: startX,
      y: startY - 32,
      text: title,
      color: '#1e293b',
      fontSize: 17
    }
  ];

  // Bit ruler labels (0, 8, 16, 24, 31)
  [0, Math.floor(bitsPerRow / 4), Math.floor(bitsPerRow / 2), Math.floor((bitsPerRow * 3) / 4), bitsPerRow - 1].forEach((b) => {
    elements.push({
      id: genId('el'),
      type: 'text',
      x: Math.round(startX + b * bitW),
      y: startY - 12,
      text: String(b),
      color: '#64748b',
      fontSize: 11
    });
  });

  let row = 0;
  let bitCursor = 0;
  for (const field of fields) {
    const bits = Math.max(1, Number(field.bits) || 8);
    if (bitCursor + bits > bitsPerRow) {
      row += 1;
      bitCursor = 0;
    }
    const x = Math.round(startX + bitCursor * bitW);
    const y = Math.round(startY + 8 + row * rowH);
    const w = Math.round(Math.min(bitsPerRow - bitCursor, bits) * bitW);
    const color = field.color || '#2563eb';
    const label = String(field.name || `${bits}b`);
    const grp = genId('grp');

    elements.push({
      id: genId('el'),
      type: 'rect',
      groupId: grp,
      x,
      y,
      w,
      h: rowH - 2,
      color,
      fill: hexToRgba(color, 0.1),
      strokeWidth: 1.8
    });
    const fontSize = w < 85 ? 10 : w < 110 ? 11.5 : 13;
    const estW = label.length * fontSize * 0.56 + 6;
    elements.push({
      id: genId('el'),
      type: 'text',
      groupId: grp,
      x: Math.round(x + Math.max(4, (w - estW) / 2)),
      y: Math.round(y + 14),
      text: label,
      color: '#1e293b',
      fontSize
    });

    bitCursor += bits;
    if (bitCursor >= bitsPerRow) {
      row += 1;
      bitCursor = 0;
    }
  }

  return elements;
}

function generateTemplateElements(templateName, spec = {}) {
  if (templateName === 'sequence') return buildSequenceTemplate(spec);
  if (templateName === 'mindmap') return buildMindMapTemplate(spec);
  if (templateName === 'neural_network') return buildNeuralNetworkTemplate(spec);
  if (templateName === 'packet') return buildPacketTemplate(spec);
  throw new Error(`Unknown template "${templateName}". Expected: sequence, mindmap, neural_network, or packet.`);
}

module.exports = {
  generateTemplateElements
};
