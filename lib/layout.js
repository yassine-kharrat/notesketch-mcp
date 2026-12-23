const crypto = require('node:crypto');
const dagre = require('@dagrejs/dagre');

function genId(prefix = 'el') {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function hexToRgba(hex, alpha) {
  const clean = String(hex || '#2563eb').replace('#', '');
  if (clean.length !== 6) return `rgba(37, 99, 235, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Word-wrap text into lines fitting maxCharWidth.
 */
function wrapText(text, maxCharsPerLine = 26) {
  const paragraphs = String(text || '').split(/\r?\n/);
  const lines = [];
  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (candidate.length <= maxCharsPerLine) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines.length ? lines : [''];
}

/**
 * Compute tight box dimensions with padding & wrapped lines for any node shape.
 */
function sizeNodeForText(node) {
  const shape = node.shape || 'rect';
  const fontSize = Number.isFinite(node.fontSize) ? node.fontSize : 15;
  const charW = fontSize * 0.56;
  const lineH = Math.round(fontSize * 1.38);

  if (shape === 'table') {
    const headers = Array.isArray(node.headers) ? node.headers : [];
    const rows = Array.isArray(node.rows) ? node.rows : [];
    const colCount = Math.max(headers.length, ...rows.map((r) => (Array.isArray(r) ? r.length : 0)), 1);
    const colWidths = new Array(colCount).fill(70);
    for (let c = 0; c < colCount; c++) {
      const hLen = headers[c] !== undefined ? String(headers[c]).length : 0;
      const rLens = rows.map((r) => (r && r[c] !== undefined ? String(r[c]).length : 0));
      const maxLen = Math.max(hLen, ...rLens, 4);
      colWidths[c] = Math.max(76, Math.min(220, Math.round(maxLen * charW + 24)));
    }
    const titleH = node.label ? 32 : 0;
    const rowH = 28;
    const headerH = headers.length ? 30 : 0;
    const w = Number.isFinite(node.width) ? node.width : colWidths.reduce((a, b) => a + b, 0);
    const h = Number.isFinite(node.height) ? node.height : Math.max(80, titleH + headerH + rows.length * rowH);
    return {
      w,
      h,
      wrappedText: node.label || '',
      lines: node.label ? [node.label] : [],
      colWidths
    };
  }

  const maxChars = shape === 'diamond' ? 18 : shape === 'actor' ? 20 : 26;
  const lines = wrapText(node.label || node.id || 'Node', maxChars);
  const longest = Math.max(...lines.map((l) => l.length), 5);
  const textW = Math.ceil(longest * charW);
  const textH = lines.length * lineH;

  let w = Math.max(128, textW + 36);
  let h = Math.max(58, textH + 26);

  if (shape === 'diamond') {
    w = Math.max(150, Math.ceil(textW * 1.65 + 48));
    h = Math.max(92, Math.ceil(textH * 1.75 + 40));
  } else if (shape === 'cylinder') {
    w = Math.max(136, textW + 40);
    h = Math.max(76, textH + 42);
  } else if (shape === 'cloud') {
    w = Math.max(176, textW + 78);
    h = Math.max(96, textH + 58);
  } else if (shape === 'actor') {
    w = Math.max(116, textW + 28);
    h = Math.max(106, 70 + textH + 14);
  } else if (shape === 'ellipse') {
    w = Math.max(136, Math.ceil(textW * 1.25 + 40));
    h = Math.max(68, Math.ceil(textH * 1.25 + 32));
  }

  if (Number.isFinite(node.width)) w = Math.max(node.width, w);
  if (Number.isFinite(node.height)) h = Math.max(node.height, h);

  return {
    w: Math.round(w),
    h: Math.round(h),
    wrappedText: lines.join('\n'),
    lines
  };
}

function getElementBounds(el) {
  if (!el) return { x: 0, y: 0, w: 0, h: 0 };
  if (el.type === 'pen' || el.type === 'highlighter' || el.type === 'polygon') {
    const pts = el.points || [];
    if (!pts.length) return { x: 0, y: 0, w: 10, h: 10 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return { x: minX, y: minY, w: Math.max(10, maxX - minX), h: Math.max(10, maxY - minY) };
  }
  if (el.type === 'line' || el.type === 'arrow') {
    const pts = [{ x: el.x1, y: el.y1 }, ...(el.waypoints || []), { x: el.x2, y: el.y2 }];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return { x: minX, y: minY, w: Math.max(8, maxX - minX), h: Math.max(8, maxY - minY) };
  }
  if (el.type === 'text') {
    const lines = String(el.text || '').split('\n');
    const fs = el.fontSize || 16;
    const maxLen = Math.max(...lines.map((l) => l.length), 1);
    return { x: el.x, y: el.y, w: Math.ceil(maxLen * fs * 0.56 + 6), h: Math.ceil(lines.length * fs * 1.35) };
  }
  if (el.type === 'path') {
    if (Number.isFinite(el.w) && Number.isFinite(el.h)) {
      return { x: el.x || 0, y: el.y || 0, w: el.w, h: el.h };
    }
    return { x: el.x || 0, y: el.y || 0, w: 120, h: 120 };
  }
  return { x: el.x || 0, y: el.y || 0, w: el.w || 100, h: el.h || 60 };
}

function rectsOverlap(a, b, margin = 2) {
  return (
    a.x + margin < b.x + b.w &&
    a.x + a.w - margin > b.x &&
    a.y + margin < b.y + b.h &&
    a.y + a.h - margin > b.y
  );
}

function segmentIntersectsRect(p1, p2, rect, pad = 6) {
  const rx = rect.x - pad;
  const ry = rect.y - pad;
  const rw = rect.w + pad * 2;
  const rh = rect.h + pad * 2;

  const steps = 16;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = p1.x + (p2.x - p1.x) * t;
    const y = p1.y + (p2.y - p1.y) * t;
    if (x >= rx && x <= rx + rw && y >= ry && y <= ry + rh) return true;
  }
  return false;
}

/**
 * Compute obstacle-aware port points and intermediate waypoints between two shapes.
 */
function routeConnector(fromBox, toBox, obstacleBoxes, isBackEdge = false, edgeIndex = 0) {
  const fcx = fromBox.x + fromBox.w / 2;
  const fcy = fromBox.y + fromBox.h / 2;
  const tcx = toBox.x + toBox.w / 2;
  const tcy = toBox.y + toBox.h / 2;
  const dx = tcx - fcx;
  const dy = tcy - fcy;

  let fromSide = 'right';
  let toSide = 'left';
  if (Math.abs(dy) >= Math.abs(dx)) {
    fromSide = dy >= 0 ? 'bottom' : 'top';
    toSide = dy >= 0 ? 'top' : 'bottom';
  } else if (dx < 0) {
    fromSide = 'left';
    toSide = 'right';
  }

  const port = (b, side, gap = 3) => {
    if (side === 'top') return { x: b.x + b.w / 2, y: b.y - gap };
    if (side === 'bottom') return { x: b.x + b.w / 2, y: b.y + b.h + gap };
    if (side === 'left') return { x: b.x - gap, y: b.y + b.h / 2 };
    return { x: b.x + b.w + gap, y: b.y + b.h / 2 };
  };

  let p1 = port(fromBox, fromSide);
  let p2 = port(toBox, toSide);
  const waypoints = [];

  // Self-loop routing
  if (fromBox === toBox) {
    p1 = port(fromBox, 'right');
    p2 = port(toBox, 'top');
    waypoints.push(
      { x: Math.round(fromBox.x + fromBox.w + 38), y: Math.round(p1.y) },
      { x: Math.round(fromBox.x + fromBox.w + 38), y: Math.round(fromBox.y - 34) },
      { x: Math.round(p2.x), y: Math.round(fromBox.y - 34) }
    );
    return { p1, p2, waypoints, fromSide: 'right', toSide: 'top' };
  }

  // Check if direct line crosses an obstacle; if so, route around cleanly
  const blockers = obstacleBoxes.filter(
    (b) => b !== fromBox && b !== toBox && segmentIntersectsRect(p1, p2, b, 8)
  );

  if (blockers.length > 0 || isBackEdge) {
    const laneOffset = 32 + (edgeIndex % 4) * 18;
    if (Math.abs(dy) >= Math.abs(dx)) {
      const minX = Math.min(...blockers.map((b) => b.x), fromBox.x, toBox.x);
      const maxX = Math.max(...blockers.map((b) => b.x + b.w), fromBox.x + fromBox.w, toBox.x + toBox.w);
      const goRight = Math.abs(fcx - maxX) <= Math.abs(fcx - minX);
      const detourX = Math.round(goRight ? maxX + laneOffset : minX - laneOffset);
      fromSide = goRight ? 'right' : 'left';
      toSide = goRight ? 'right' : 'left';
      p1 = port(fromBox, fromSide);
      p2 = port(toBox, toSide);
      waypoints.push({ x: detourX, y: Math.round(p1.y) }, { x: detourX, y: Math.round(p2.y) });
    } else {
      const minY = Math.min(...blockers.map((b) => b.y), fromBox.y, toBox.y);
      const maxY = Math.max(...blockers.map((b) => b.y + b.h), fromBox.y + fromBox.h, toBox.y + toBox.h);
      const goBottom = Math.abs(fcy - maxY) <= Math.abs(fcy - minY);
      const detourY = Math.round(goBottom ? maxY + laneOffset : minY - laneOffset);
      fromSide = goBottom ? 'bottom' : 'top';
      toSide = goBottom ? 'bottom' : 'top';
      p1 = port(fromBox, fromSide);
      p2 = port(toBox, toSide);
      waypoints.push({ x: Math.round(p1.x), y: detourY }, { x: Math.round(p2.x), y: detourY });
    }
  }

  return { p1, p2, waypoints, fromSide, toSide };
}

/**
 * Lay out a directed graph (with branches, cycles, and optional containers) using Dagre.
 */
function layoutDiagram(args) {
  const nodes = Array.isArray(args.nodes) ? args.nodes : [];
  const edges = Array.isArray(args.edges) ? args.edges : [];
  const containers = Array.isArray(args.containers) ? args.containers : [];
  const layout = args.layout || 'TB';

  const rankdirMap = {
    horizontal: 'LR',
    vertical: 'TB',
    LR: 'LR',
    TB: 'TB',
    RL: 'RL',
    BT: 'BT'
  };
  const rankdir = rankdirMap[layout] || 'TB';
  const startX = Number.isFinite(args.startX) ? args.startX : 80;
  const startY = Number.isFinite(args.startY) ? args.startY : 80;
  const nodesep = Number.isFinite(args.gapX) ? args.gapX : 54;
  const ranksep = Number.isFinite(args.gapY) ? args.gapY : 76;

  const g = new dagre.graphlib.Graph({ compound: true, multigraph: true });
  g.setGraph({ rankdir, nodesep, ranksep, marginx: 24, marginy: 24 });
  g.setDefaultEdgeLabel(() => ({}));

  const containerMeta = new Map();
  for (const c of containers) {
    const cid = String(c.id || c.title || genId('cnt'));
    containerMeta.set(cid, {
      id: cid,
      title: String(c.title || c.label || cid),
      color: c.color || '#64748b',
      fill: c.fill || hexToRgba(c.color || '#64748b', 0.05),
      dashed: c.dashed !== false,
      step: c.step,
      layerId: c.layerId
    });
    g.setNode(cid, { label: cid, clusterLabelPos: 'top' });
  }

  const nodeSpecs = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const nid = String(n.id || n.label || `node_${i + 1}`);
    const sized = sizeNodeForText(n);
    nodeSpecs.set(nid, { raw: n, sized, nid });
    g.setNode(nid, { width: sized.w, height: sized.h });
    const parentId = n.container || n.parent;
    if (parentId && containerMeta.has(String(parentId))) {
      g.setParent(nid, String(parentId));
    }
  }

  edges.forEach((e, idx) => {
    const from = String(e.from);
    const to = String(e.to);
    if (nodeSpecs.has(from) && nodeSpecs.has(to)) {
      g.setEdge(from, to, { idx }, `edge_${idx}`);
    }
  });

  // Only run dagre when nodes lack explicit positions
  const allManual = nodes.length > 0 && nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y));
  if (!allManual && nodes.length > 0) {
    dagre.layout(g);
  }

  // Normalize graph coordinates so top-left aligns with (startX, startY)
  let minGX = Infinity;
  let minGY = Infinity;
  if (!allManual) {
    for (const [nid, spec] of nodeSpecs.entries()) {
      const gn = g.node(nid);
      if (gn && Number.isFinite(gn.x) && Number.isFinite(gn.y)) {
        minGX = Math.min(minGX, gn.x - spec.sized.w / 2);
        minGY = Math.min(minGY, gn.y - spec.sized.h / 2);
      }
    }
    for (const cid of containerMeta.keys()) {
      const gc = g.node(cid);
      if (gc && Number.isFinite(gc.x) && Number.isFinite(gc.width)) {
        minGX = Math.min(minGX, gc.x - gc.width / 2);
        minGY = Math.min(minGY, gc.y - gc.height / 2);
      }
    }
  }
  const offsetX = Number.isFinite(minGX) ? startX - minGX : 0;
  const offsetY = Number.isFinite(minGY) ? startY - minGY : 0;

  const elements = [];
  const placedShapes = new Map();
  const obstacleBoxes = [];

  // 1. Emit Containers first (behind nodes), nudging overlapping sibling containers apart
  const containerEls = [];
  for (const [cid, meta] of containerMeta.entries()) {
    const gc = g.node(cid);
    const childSpecs = Array.from(nodeSpecs.values()).filter(
      (s) => String(s.raw.container || s.raw.parent || '') === cid
    );
    let cx, cy, cw, ch;
    if (gc && Number.isFinite(gc.x) && Number.isFinite(gc.width) && !allManual) {
      cx = Math.round(gc.x - gc.width / 2 + offsetX - 18);
      cy = Math.round(gc.y - gc.height / 2 + offsetY - 34);
      cw = Math.round(gc.width + 36);
      ch = Math.round(gc.height + 52);
    } else if (childSpecs.length) {
      let lx = Infinity, ly = Infinity, rx = -Infinity, by = -Infinity;
      for (const s of childSpecs) {
        const nx = s.raw.x || 0;
        const ny = s.raw.y || 0;
        lx = Math.min(lx, nx);
        ly = Math.min(ly, ny);
        rx = Math.max(rx, nx + s.sized.w);
        by = Math.max(by, ny + s.sized.h);
      }
      cx = Math.round(lx - 22);
      cy = Math.round(ly - 40);
      cw = Math.round(rx - lx + 44);
      ch = Math.round(by - ly + 62);
    } else {
      continue;
    }

    containerEls.push({
      id: genId('cnt'),
      type: 'container',
      _cid: cid,
      x: cx,
      y: cy,
      w: cw,
      h: ch,
      title: meta.title,
      color: meta.color,
      fill: meta.fill,
      dashed: meta.dashed,
      strokeWidth: 1.8,
      ...(meta.step !== undefined ? { step: meta.step } : {}),
      ...(meta.layerId ? { layerId: meta.layerId } : {})
    });
  }

  // Ensure sibling containers don't overlap vertically when dagre packs them closely
  containerEls.sort((a, b) => a.y - b.y);
  const containerShiftMap = new Map();
  for (let i = 1; i < containerEls.length; i++) {
    const prev = containerEls[i - 1];
    const cur = containerEls[i];
    const horizOverlap = cur.x < prev.x + prev.w && cur.x + cur.w > prev.x;
    const minTop = prev.y + prev.h + 26;
    if (horizOverlap && cur.y < minTop) {
      const shiftY = minTop - cur.y;
      cur.y += shiftY;
      containerShiftMap.set(cur._cid, shiftY);
    }
  }
  for (const c of containerEls) {
    delete c._cid;
    elements.push(c);
  }

  // 2. Emit Nodes
  for (const [nid, spec] of nodeSpecs.entries()) {
    const n = spec.raw;
    const gn = g.node(nid);
    const x = Number.isFinite(n.x)
      ? Math.round(n.x)
      : Math.round((gn ? gn.x - spec.sized.w / 2 : startX) + offsetX);
    const cidShift = containerShiftMap.get(String(n.container || n.parent || '')) || 0;
    const y = (Number.isFinite(n.y)
      ? Math.round(n.y)
      : Math.round((gn ? gn.y - spec.sized.h / 2 : startY) + offsetY)) + cidShift;
    const w = spec.sized.w;
    const h = spec.sized.h;

    const shapeType = ['rect', 'ellipse', 'diamond', 'cylinder', 'cloud', 'actor', 'table'].includes(n.shape)
      ? n.shape
      : 'rect';
    const color = n.color || '#2563eb';
    const fill = n.fill || hexToRgba(color, 0.09);
    const shapeId = genId('el');
    const groupId = genId('grp');

    const shapeEl = {
      id: shapeId,
      type: shapeType,
      groupId,
      x,
      y,
      w,
      h,
      color,
      fill,
      strokeWidth: Number.isFinite(n.strokeWidth) ? n.strokeWidth : 2,
      ...(n.dashed ? { dashed: true } : {}),
      ...(n.step !== undefined ? { step: n.step } : {}),
      ...(n.layerId ? { layerId: n.layerId } : {})
    };

    if (shapeType === 'table') {
      shapeEl.title = n.label || '';
      shapeEl.headers = Array.isArray(n.headers) ? n.headers : [];
      shapeEl.rows = Array.isArray(n.rows) ? n.rows : [];
      shapeEl.colWidths = spec.sized.colWidths;
      elements.push(shapeEl);
    } else {
      elements.push(shapeEl);
      const fs = Number.isFinite(n.fontSize) ? n.fontSize : 15;
      const lines = spec.sized.lines;
      const longest = Math.max(...lines.map((l) => l.length), 1);
      const estW = longest * fs * 0.56;
      const estH = lines.length * fs * 1.35;
      const textX = Math.round(x + Math.max(8, (w - estW) / 2));
      const textY = shapeType === 'actor'
        ? Math.round(y + h - estH - 8)
        : shapeType === 'cylinder'
          ? Math.round(y + 18 + Math.max(4, (h - 24 - estH) / 2))
          : shapeType === 'cloud'
            ? Math.round(y + h * 0.44 - estH / 2 + 6)
            : Math.round(y + Math.max(8, (h - estH) / 2));

      elements.push({
        id: genId('el'),
        type: 'text',
        groupId,
        x: textX,
        y: textY,
        text: spec.sized.wrappedText,
        color: n.textColor || '#1e293b',
        fontSize: fs,
        ...(n.step !== undefined ? { step: n.step } : {}),
        ...(n.layerId ? { layerId: n.layerId } : {})
      });
    }

    placedShapes.set(nid, shapeEl);
    obstacleBoxes.push(shapeEl);
  }

  // 3. Emit Routed Sticky Edges + Readable Labels
  edges.forEach((edge, idx) => {
    const fromEl = placedShapes.get(String(edge.from));
    const toEl = placedShapes.get(String(edge.to));
    if (!fromEl || !toEl) return;

    const isBack =
      (rankdir === 'TB' && toEl.y < fromEl.y) ||
      (rankdir === 'LR' && toEl.x < fromEl.x);
    const routed = routeConnector(fromEl, toEl, obstacleBoxes, isBack, idx);
    const arrowColor = edge.color || '#475569';

    elements.push({
      id: genId('el'),
      type: edge.kind === 'line' ? 'line' : 'arrow',
      x1: Math.round(routed.p1.x),
      y1: Math.round(routed.p1.y),
      x2: Math.round(routed.p2.x),
      y2: Math.round(routed.p2.y),
      ...(routed.waypoints.length ? { waypoints: routed.waypoints } : {}),
      color: arrowColor,
      strokeWidth: Number.isFinite(edge.strokeWidth) ? edge.strokeWidth : 2.2,
      ...(edge.dashed ? { dashed: true } : {}),
      ...(edge.bidirectional ? { bidirectional: true } : {}),
      ...(edge.animate ? { animate: true } : {}),
      ...(edge.step !== undefined ? { step: edge.step } : {}),
      ...(edge.layerId ? { layerId: edge.layerId } : {}),
      startBinding: { elementId: fromEl.id, side: routed.fromSide },
      endBinding: { elementId: toEl.id, side: routed.toSide }
    });

    if (edge.label) {
      const pts = [routed.p1, ...routed.waypoints, routed.p2];
      const midIdx = Math.floor((pts.length - 1) / 2);
      const a = pts[midIdx];
      const b = pts[midIdx + 1];
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const labelText = String(edge.label);
      const lw = labelText.length * 7.5 + 14;
      elements.push({
        id: genId('el'),
        type: 'rect',
        x: Math.round(mx - lw / 2),
        y: Math.round(my - 12),
        w: Math.round(lw),
        h: 22,
        color: 'transparent',
        fill: '#ffffff',
        strokeWidth: 0,
        _stepHideBadge: true,
        ...(edge.step !== undefined ? { step: edge.step } : {}),
        ...(edge.layerId ? { layerId: edge.layerId } : {})
      });
      elements.push({
        id: genId('el'),
        type: 'text',
        x: Math.round(mx - (labelText.length * 7.2) / 2),
        y: Math.round(my - 9),
        text: labelText,
        color: arrowColor,
        fontSize: 13,
        _stepHideBadge: true,
        ...(edge.step !== undefined ? { step: edge.step } : {}),
        ...(edge.layerId ? { layerId: edge.layerId } : {})
      });
    }
  });

  return elements;
}

/**
 * Validate a whiteboard for overlapping elements or text overflowing its container/shape.
 */
function validateWhiteboard(elements) {
  const list = Array.isArray(elements) ? elements : [];
  const overlaps = [];
  const clippedTexts = [];
  const edgeCrossings = [];

  const shapeBoxes = list.filter((e) =>
    ['rect', 'ellipse', 'diamond', 'cylinder', 'cloud', 'actor', 'table', 'image', 'latex', 'code', 'chart'].includes(e.type)
  );
  const solidShapes = shapeBoxes.filter(
    (e) => e.strokeWidth !== 0 && !(e.type === 'rect' && e.h <= 26)
  );

  // Check pairwise overlaps among solid shapes (ignoring same-group or tiny edge-label pill boxes)
  for (let i = 0; i < solidShapes.length; i++) {
    for (let j = i + 1; j < solidShapes.length; j++) {
      const a = solidShapes[i];
      const b = solidShapes[j];
      if (a.groupId && a.groupId === b.groupId) continue;
      const ba = getElementBounds(a);
      const bb = getElementBounds(b);
      if (rectsOverlap(ba, bb, 4)) {
        overlaps.push({
          elementA: a.id,
          elementB: b.id,
          typeA: a.type,
          typeB: b.type
        });
      }
    }
  }

  // Check text clipping inside grouped parent shapes
  const textEls = list.filter((e) => e.type === 'text' && e.groupId);
  for (const t of textEls) {
    const parent = shapeBoxes.find((s) => s.groupId === t.groupId);
    if (!parent) continue;
    const tb = getElementBounds(t);
    const pb = getElementBounds(parent);
    if (
      tb.x < pb.x - 2 ||
      tb.y < pb.y - 2 ||
      tb.x + tb.w > pb.x + pb.w + 4 ||
      tb.y + tb.h > pb.y + pb.h + 4
    ) {
      clippedTexts.push({
        textId: t.id,
        parentId: parent.id,
        textPreview: String(t.text || '').slice(0, 40),
        textBounds: tb,
        parentBounds: pb
      });
    }
  }

  // Check arrows and lines crossing through solid shapes (interior intersection)
  const connectors = list.filter((e) => e.type === 'arrow' || e.type === 'line');
  for (const conn of connectors) {
    const pts = [{ x: conn.x1, y: conn.y1 }, ...(conn.waypoints || []), { x: conn.x2, y: conn.y2 }];
    const boundStart = conn.startBinding && conn.startBinding.elementId;
    const boundEnd = conn.endBinding && conn.endBinding.elementId;
    const seenShapes = new Set();

    for (let k = 0; k < pts.length - 1; k++) {
      const p1 = pts[k];
      const p2 = pts[k + 1];
      for (const shape of solidShapes) {
        if (seenShapes.has(shape.id)) continue;
        const b = getElementBounds(shape);
        const ix = b.x + 5;
        const iy = b.y + 5;
        const iw = b.w - 10;
        const ih = b.h - 10;
        if (iw <= 0 || ih <= 0) continue;

        const isStartAttached = k === 0 && shape.id === boundStart;
        const isEndAttached = k === pts.length - 2 && shape.id === boundEnd;

        let hits = 0;
        for (let s = 1; s < 20; s++) {
          const t = s / 20;
          if (isStartAttached && t <= 0.2) continue;
          if (isEndAttached && t >= 0.8) continue;
          const px = p1.x + (p2.x - p1.x) * t;
          const py = p1.y + (p2.y - p1.y) * t;
          if (px > ix && px < ix + iw && py > iy && py < iy + ih) {
            hits++;
          }
        }
        if (hits >= 1) {
          seenShapes.add(shape.id);
          edgeCrossings.push({
            connectorId: conn.id,
            shapeId: shape.id,
            shapeType: shape.type
          });
        }
      }
    }
  }

  return {
    valid: overlaps.length === 0 && clippedTexts.length === 0 && edgeCrossings.length === 0,
    elementCount: list.length,
    overlaps,
    clippedTexts,
    edgeCrossings
  };
}

module.exports = {
  genId,
  hexToRgba,
  wrapText,
  sizeNodeForText,
  getElementBounds,
  layoutDiagram,
  validateWhiteboard
};
