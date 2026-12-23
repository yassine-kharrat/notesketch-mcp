const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');
const { getElementBounds } = require('./layout.js');
const { renderLatexToSvg } = require('./latex.js');

function escXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildChartSvgContent(el, dark = false) {
  const x = el.x || 0;
  const y = el.y || 0;
  const w = el.w || 420;
  const h = el.h || 260;
  const padL = 48;
  const padR = 20;
  const padT = el.title ? 34 : 18;
  const padB = 34;
  const pw = Math.max(40, w - padL - padR);
  const ph = Math.max(40, h - padT - padB);
  const bg = dark ? '#1e222a' : '#ffffff';
  const border = dark ? '#334155' : '#cbd5e1';
  const fg = dark ? '#e2e8f0' : '#1e293b';
  const gridCol = dark ? '#2d333d' : '#e2e8f0';

  const series = Array.isArray(el.series) ? el.series : [];
  let minX = Number.isFinite(el.minX) ? el.minX : Infinity;
  let maxX = Number.isFinite(el.maxX) ? el.maxX : -Infinity;
  let minY = Number.isFinite(el.minY) ? el.minY : Infinity;
  let maxY = Number.isFinite(el.maxY) ? el.maxY : -Infinity;

  for (const s of series) {
    for (const p of s.points || []) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX) || minX === maxX) { minX = 0; maxX = 10; }
  if (!Number.isFinite(minY) || minY === maxY) { minY = 0; maxY = 10; }
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;

  const mapX = (vx) => x + padL + ((vx - minX) / spanX) * pw;
  const mapY = (vy) => y + padT + ph - ((vy - minY) / spanY) * ph;

  let out = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${bg}" stroke="${border}" stroke-width="1.5"/>`;
  if (el.title) {
    out += `<text x="${x + w / 2}" y="${y + 22}" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="14" font-weight="600" fill="${fg}">${escXml(el.title)}</text>`;
  }

  for (let i = 0; i <= 4; i++) {
    const gx = x + padL + (pw * i) / 4;
    const gy = y + padT + (ph * i) / 4;
    const vx = (minX + (spanX * i) / 4).toFixed(1);
    const vy = (maxY - (spanY * i) / 4).toFixed(1);
    out += `<line x1="${gx}" y1="${y + padT}" x2="${gx}" y2="${y + padT + ph}" stroke="${gridCol}" stroke-width="1"/>`;
    out += `<line x1="${x + padL}" y1="${gy}" x2="${x + padL + pw}" y2="${gy}" stroke="${gridCol}" stroke-width="1"/>`;
    out += `<text x="${gx}" y="${y + padT + ph + 15}" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="10" fill="#64748b">${vx}</text>`;
    out += `<text x="${x + padL - 6}" y="${gy + 3}" text-anchor="end" font-family="Segoe UI, Arial, sans-serif" font-size="10" fill="#64748b">${vy}</text>`;
  }

  out += `<line x1="${x + padL}" y1="${y + padT}" x2="${x + padL}" y2="${y + padT + ph}" stroke="${fg}" stroke-width="1.4"/>`;
  out += `<line x1="${x + padL}" y1="${y + padT + ph}" x2="${x + padL + pw}" y2="${y + padT + ph}" stroke="${fg}" stroke-width="1.4"/>`;

  const palette = ['#2563eb', '#059669', '#e11d48', '#7c3aed', '#eab308'];
  series.forEach((s, idx) => {
    const col = s.color || palette[idx % palette.length];
    const pts = s.points || [];
    if (el.chartType === 'bar') {
      const bw = Math.max(8, (pw / Math.max(1, pts.length)) * 0.6);
      pts.forEach((p, bi) => {
        const bx = x + padL + ((bi + 0.5) / Math.max(1, pts.length)) * pw - bw / 2;
        const by = mapY(p.y);
        const bh = Math.max(2, y + padT + ph - by);
        out += `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${col}" fill-opacity="0.82"/>`;
      });
    } else if (el.chartType === 'scatter') {
      for (const p of pts) {
        out += `<circle cx="${mapX(p.x).toFixed(1)}" cy="${mapY(p.y).toFixed(1)}" r="4" fill="${col}"/>`;
      }
    } else if (pts.length > 1) {
      const d = pts.map((p, pi) => `${pi === 0 ? 'M' : 'L'}${mapX(p.x).toFixed(1)},${mapY(p.y).toFixed(1)}`).join(' ');
      out += `<path d="${d}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
  });

  return out;
}

function renderElementSvg(el, assetsDir) {
  const color = el.color || '#1e293b';
  const sw = Number.isFinite(el.strokeWidth) ? el.strokeWidth : 2;
  const dashAttr = el.dashed ? ' stroke-dasharray="7 5"' : '';
  const fill = el.fill || 'none';
  const opacityAttr = Number.isFinite(el.opacity) ? ` opacity="${el.opacity}"` : '';

  const bounds = getElementBounds(el);
  const cx = bounds.x + bounds.w / 2;
  const cy = bounds.y + bounds.h / 2;
  const rotAttr = el.rotation ? ` transform="rotate(${el.rotation} ${cx} ${cy})"` : '';

  let body = '';

  if (el.type === 'rect' || el.type === 'container') {
    const r = el.type === 'container' ? 10 : Math.min(8, (el.w || 0) * 0.15, (el.h || 0) * 0.15);
    body += `<rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" rx="${r}" fill="${fill}" stroke="${color}" stroke-width="${sw}"${dashAttr}/>`;
    if (el.type === 'container' && el.title) {
      body += `<text x="${el.x + 12}" y="${el.y + 21}" font-family="Segoe UI, Arial, sans-serif" font-size="13" font-weight="700" fill="${color}">${escXml(el.title)}</text>`;
    }
  } else if (el.type === 'ellipse') {
    body += `<ellipse cx="${el.x + el.w / 2}" cy="${el.y + el.h / 2}" rx="${Math.abs(el.w / 2)}" ry="${Math.abs(el.h / 2)}" fill="${fill}" stroke="${color}" stroke-width="${sw}"${dashAttr}/>`;
  } else if (el.type === 'diamond') {
    const mx = el.x + el.w / 2;
    const my = el.y + el.h / 2;
    const pts = `${mx},${el.y} ${el.x + el.w},${my} ${mx},${el.y + el.h} ${el.x},${my}`;
    body += `<polygon points="${pts}" fill="${fill}" stroke="${color}" stroke-width="${sw}"${dashAttr} stroke-linejoin="round"/>`;
  } else if (el.type === 'cylinder') {
    const ry = Math.min(14, el.h * 0.18);
    const x = el.x, y = el.y, w = el.w, h = el.h;
    body += `<path d="M${x},${y + ry} L${x},${y + h - ry} A${w / 2},${ry} 0 0 0 ${x + w},${y + h - ry} L${x + w},${y + ry}" fill="${fill}" stroke="${color}" stroke-width="${sw}"${dashAttr}/>`;
    body += `<ellipse cx="${x + w / 2}" cy="${y + ry}" rx="${w / 2}" ry="${ry}" fill="${fill}" stroke="${color}" stroke-width="${sw}"${dashAttr}/>`;
  } else if (el.type === 'cloud') {
    const x = el.x, y = el.y, w = el.w, h = el.h;
    const d = [
      `M ${x + w * 0.25} ${y + h * 0.78}`,
      `C ${x + w * 0.05} ${y + h * 0.78}, ${x + w * 0.03} ${y + h * 0.45}, ${x + w * 0.20} ${y + h * 0.40}`,
      `C ${x + w * 0.20} ${y + h * 0.16}, ${x + w * 0.46} ${y + h * 0.10}, ${x + w * 0.58} ${y + h * 0.24}`,
      `C ${x + w * 0.72} ${y + h * 0.10}, ${x + w * 0.92} ${y + h * 0.24}, ${x + w * 0.88} ${y + h * 0.44}`,
      `C ${x + w * 0.99} ${y + h * 0.52}, ${x + w * 0.94} ${y + h * 0.78}, ${x + w * 0.76} ${y + h * 0.78}`,
      'Z'
    ].join(' ');
    body += `<path d="${d}" fill="${fill}" stroke="${color}" stroke-width="${sw}"${dashAttr} stroke-linejoin="round"/>`;
  } else if (el.type === 'actor') {
    const acx = el.x + el.w / 2;
    const headR = 11;
    const headY = el.y + 16;
    body += `<circle cx="${acx}" cy="${headY}" r="${headR}" fill="${fill}" stroke="${color}" stroke-width="${sw}"/>`;
    body += `<line x1="${acx}" y1="${headY + headR}" x2="${acx}" y2="${headY + 34}" stroke="${color}" stroke-width="${sw}" stroke-linecap="round"/>`;
    body += `<line x1="${acx - 16}" y1="${headY + 20}" x2="${acx + 16}" y2="${headY + 20}" stroke="${color}" stroke-width="${sw}" stroke-linecap="round"/>`;
    body += `<line x1="${acx}" y1="${headY + 34}" x2="${acx - 13}" y2="${headY + 52}" stroke="${color}" stroke-width="${sw}" stroke-linecap="round"/>`;
    body += `<line x1="${acx}" y1="${headY + 34}" x2="${acx + 13}" y2="${headY + 52}" stroke="${color}" stroke-width="${sw}" stroke-linecap="round"/>`;
  } else if (el.type === 'table') {
    const headers = Array.isArray(el.headers) ? el.headers : [];
    const rows = Array.isArray(el.rows) ? el.rows : [];
    const colCount = Math.max(headers.length, ...rows.map((r) => (Array.isArray(r) ? r.length : 0)), 1);
    const colWidths = Array.isArray(el.colWidths) && el.colWidths.length === colCount
      ? el.colWidths
      : new Array(colCount).fill(el.w / colCount);
    let curY = el.y;
    body += `<rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" rx="6" fill="#ffffff" stroke="${color}" stroke-width="${sw}"/>`;
    if (el.title) {
      body += `<rect x="${el.x}" y="${curY}" width="${el.w}" height="30" rx="6" fill="${fill}" stroke="${color}" stroke-width="1"/>`;
      body += `<text x="${el.x + 10}" y="${curY + 20}" font-family="Segoe UI, Arial, sans-serif" font-size="13" font-weight="700" fill="${color}">${escXml(el.title)}</text>`;
      curY += 30;
    }
    if (headers.length) {
      let curX = el.x;
      for (let c = 0; c < colCount; c++) {
        const cw = colWidths[c];
        body += `<rect x="${curX}" y="${curY}" width="${cw}" height="28" fill="${fill}" stroke="${color}" stroke-width="1"/>`;
        body += `<text x="${curX + 8}" y="${curY + 18}" font-family="Segoe UI, Arial, sans-serif" font-size="12" font-weight="600" fill="#1e293b">${escXml(headers[c] ?? '')}</text>`;
        curX += cw;
      }
      curY += 28;
    }
    for (const row of rows) {
      let curX = el.x;
      for (let c = 0; c < colCount; c++) {
        const cw = colWidths[c];
        body += `<rect x="${curX}" y="${curY}" width="${cw}" height="28" fill="none" stroke="${color}" stroke-width="1"/>`;
        body += `<text x="${curX + 8}" y="${curY + 18}" font-family="Segoe UI, Arial, sans-serif" font-size="12" fill="#1e293b">${escXml((row && row[c]) ?? '')}</text>`;
        curX += cw;
      }
      curY += 28;
    }
  } else if (el.type === 'line' || el.type === 'arrow') {
    const pts = [{ x: el.x1, y: el.y1 }, ...(el.waypoints || []), { x: el.x2, y: el.y2 }];
    const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
    body += `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sw}"${dashAttr} stroke-linecap="round" stroke-linejoin="round"/>`;
    if (el.type === 'arrow') {
      const headLen = 11 + sw;
      const prev = pts[pts.length - 2];
      const end = pts[pts.length - 1];
      const ang = Math.atan2(end.y - prev.y, end.x - prev.x);
      const ax1 = end.x - headLen * Math.cos(ang - Math.PI / 7);
      const ay1 = end.y - headLen * Math.sin(ang - Math.PI / 7);
      const ax2 = end.x - headLen * Math.cos(ang + Math.PI / 7);
      const ay2 = end.y - headLen * Math.sin(ang + Math.PI / 7);
      body += `<polygon points="${end.x},${end.y} ${ax1},${ay1} ${ax2},${ay2}" fill="${color}"/>`;
      if (el.bidirectional) {
        const p0 = pts[0];
        const p1 = pts[1];
        const ang0 = Math.atan2(p0.y - p1.y, p0.x - p1.x);
        const bx1 = p0.x - headLen * Math.cos(ang0 - Math.PI / 7);
        const by1 = p0.y - headLen * Math.sin(ang0 - Math.PI / 7);
        const bx2 = p0.x - headLen * Math.cos(ang0 + Math.PI / 7);
        const by2 = p0.y - headLen * Math.sin(ang0 + Math.PI / 7);
        body += `<polygon points="${p0.x},${p0.y} ${bx1},${by1} ${bx2},${by2}" fill="${color}"/>`;
      }
    }
  } else if (el.type === 'pen' || el.type === 'highlighter') {
    const pts = el.points || [];
    if (pts.length) {
      const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
      const op = el.type === 'highlighter' ? '0.4' : '1';
      body += `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${op}"/>`;
    }
  } else if (el.type === 'polygon') {
    const pts = (el.points || []).map((p) => `${p.x},${p.y}`).join(' ');
    if (pts) {
      body += `<polygon points="${pts}" fill="${fill}" stroke="${color}" stroke-width="${sw}"${dashAttr} stroke-linejoin="round"/>`;
    }
  } else if (el.type === 'path' && el.d) {
    body += `<g transform="translate(${el.x || 0}, ${el.y || 0})"><path d="${escXml(el.d)}" fill="${fill}" stroke="${color}" stroke-width="${sw}"${dashAttr}/></g>`;
  } else if (el.type === 'text') {
    const fs = el.fontSize || 16;
    const lines = String(el.text || '').split('\n');
    lines.forEach((line, idx) => {
      body += `<text x="${el.x}" y="${el.y + fs * 0.9 + idx * fs * 1.35}" font-family="Segoe UI, Arial, sans-serif" font-size="${fs}" font-weight="500" fill="${color}">${escXml(line)}</text>`;
    });
  } else if (el.type === 'code') {
    const w = el.w || 340;
    const h = el.h || 140;
    const lines = String(el.code || '').split('\n');
    body += `<rect x="${el.x}" y="${el.y}" width="${w}" height="${h}" rx="8" fill="#0f172a" stroke="#334155" stroke-width="1.5"/>`;
    body += `<text x="${el.x + 12}" y="${el.y + 18}" font-family="Consolas, monospace" font-size="11" fill="#94a3b8">${escXml(el.language || 'code')}</text>`;
    lines.forEach((line, idx) => {
      body += `<text x="${el.x + 12}" y="${el.y + 38 + idx * 17}" font-family="Consolas, monospace" font-size="12.5" fill="#e2e8f0">${escXml(line)}</text>`;
    });
  } else if (el.type === 'latex') {
    try {
      const rendered = renderLatexToSvg(el.tex || el.text || '', { color, fontSize: el.fontSize || 20 });
      body += `<g transform="translate(${el.x || 0}, ${el.y || 0})">${rendered.svg}</g>`;
    } catch {
      body += `<text x="${el.x || 0}" y="${(el.y || 0) + 18}" font-family="Consolas, monospace" font-size="14" fill="${color}">${escXml(el.tex || '')}</text>`;
    }
  } else if (el.type === 'chart') {
    body += buildChartSvgContent(el, false);
  } else if (el.type === 'image' && el.src) {
    let href = el.src;
    if (href.startsWith('/assets/') && assetsDir) {
      const filePath = path.join(assetsDir, path.basename(href));
      if (fs.existsSync(filePath)) {
        const ext = path.extname(filePath).toLowerCase().replace('.', '');
        const mime = ext === 'jpg' ? 'image/jpeg' : ext === 'svg' ? 'image/svg+xml' : `image/${ext}`;
        const b64 = fs.readFileSync(filePath).toString('base64');
        href = `data:${mime};base64,${b64}`;
      }
    }
    body += `<image x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" href="${escXml(href)}" preserveAspectRatio="none"/>`;
    if (el.caption) {
      body += `<text x="${el.x}" y="${el.y + el.h + 16}" font-family="Segoe UI, Arial, sans-serif" font-size="12" fill="#475569">${escXml(el.caption)}</text>`;
    }
  }

  const showBadge =
    el.step !== undefined &&
    el.step !== null &&
    !el._stepHideBadge &&
    el.type !== 'arrow' &&
    el.type !== 'line' &&
    !(el.type === 'text' && el.groupId) &&
    el.strokeWidth !== 0;

  if (showBadge) {
    const bx = bounds.x - 4;
    const by = bounds.y - 4;
    body += `<circle cx="${bx}" cy="${by}" r="9.5" fill="#7c3aed"/>`;
    body += `<text x="${bx}" y="${by + 3.8}" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="10.5" font-weight="700" fill="#ffffff">${escXml(el.step)}</text>`;
  }

  return `<g${rotAttr}${opacityAttr}>${body}</g>`;
}

/**
 * Render whiteboard elements to SVG and PNG buffer.
 */
function renderWhiteboardToPng(elements, options = {}) {
  const list = Array.isArray(elements) ? elements : [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  for (const el of list) {
    const b = getElementBounds(el);
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h + (el.caption ? 22 : 0));
  }

  if (!Number.isFinite(minX)) {
    minX = 0; minY = 0; maxX = 480; maxY = 260;
  }

  const pad = 32;
  const vbX = Math.floor(minX - pad);
  const vbY = Math.floor(minY - pad);
  const width = Math.max(320, Math.ceil(maxX - minX + pad * 2));
  const height = Math.max(200, Math.ceil(maxY - minY + pad * 2));

  const inner = list.map((el) => renderElementSvg(el, options.assetsDir)).join('\n');
  const bg = options.background || '#fcfbf8';
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${vbX} ${vbY} ${width} ${height}">`,
    `<rect x="${vbX}" y="${vbY}" width="${width}" height="${height}" fill="${bg}"/>`,
    inner,
    '</svg>'
  ].join('\n');

  const maxWidth = options.highRes ? 1400 : (Number.isFinite(options.maxWidth) ? options.maxWidth : 960);
  const resvg = new Resvg(svg, {
    fitTo: width > maxWidth ? { mode: 'width', value: maxWidth } : { mode: 'zoom', value: 1 }
  });
  const rendered = resvg.render();
  return {
    pngBuffer: rendered.asPng(),
    svg,
    width: rendered.width,
    height: rendered.height
  };
}

module.exports = {
  renderWhiteboardToPng
};
