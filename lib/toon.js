const { getElementBounds } = require('./layout.js');

let toonModulePromise = null;

function getToon() {
  if (!toonModulePromise) {
    toonModulePromise = import('@toon-format/toon');
  }
  return toonModulePromise;
}

async function encodeToon(data) {
  const { encode } = await getToon();
  return encode(data);
}

async function decodeToon(text) {
  const { decode } = await getToon();
  return decode(text);
}

/**
 * Strip huge inline base64 data URIs from HTML so LLM reads never suffer context bombs.
 */
function sanitizeHtmlForLlm(html) {
  return String(html || '').replace(
    /data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]{120,}/g,
    '[inline-base64-image]'
  );
}

/**
 * Normalize heterogeneous whiteboard elements into a uniform tabular array ideal for TOON.
 */
function normalizeElementsForToon(elements) {
  const list = Array.isArray(elements) ? elements : [];
  return list
    .filter((e) => !e._stepHideBadge && e.strokeWidth !== 0)
    .map((el) => {
      const b = getElementBounds(el);
      let label = el.text || el.title || el.tex || el.caption || '';
      if (!label && el.type === 'code') label = `[${el.language || 'code'}] ${String(el.code || '').split('\n')[0].slice(0, 32)}`;
      if (!label && el.type === 'image') label = el.sourceUrl || el.src || '[image]';
      if (!label && (el.type === 'pen' || el.type === 'highlighter')) label = `${(el.points || []).length} pts`;
      return {
        id: el.id || '',
        type: el.type || 'unknown',
        x: Math.round(b.x),
        y: Math.round(b.y),
        w: Math.round(b.w),
        h: Math.round(b.h),
        label: String(label).replace(/\r?\n/g, ' ').slice(0, 80),
        step: Number.isFinite(el.step) ? el.step : '',
        groupId: el.groupId || ''
      };
    });
}

module.exports = {
  encodeToon,
  decodeToon,
  sanitizeHtmlForLlm,
  normalizeElementsForToon
};
