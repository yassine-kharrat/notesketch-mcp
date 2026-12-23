const { genId } = require('./layout.js');

/**
 * Safe recursive-descent math expression evaluator for function plotting (supports x, constants, +, -, *, /, ^, and Math functions).
 */
function compileMathExpression(expr) {
  const src = String(expr || '').trim();
  if (!src) throw new Error('Equation expression cannot be empty.');
  let pos = 0;

  const peek = () => src[pos] || '';
  const skipWs = () => {
    while (pos < src.length && /\s/.test(src[pos])) pos++;
  };

  function parseExpr() {
    let left = parseTerm();
    while (true) {
      skipWs();
      if (peek() === '+') {
        pos++;
        const r = parseTerm();
        const prev = left;
        left = (x) => prev(x) + r(x);
      } else if (peek() === '-') {
        pos++;
        const r = parseTerm();
        const prev = left;
        left = (x) => prev(x) - r(x);
      } else {
        break;
      }
    }
    return left;
  }

  function parseTerm() {
    let left = parsePower();
    while (true) {
      skipWs();
      if (peek() === '*') {
        pos++;
        const r = parsePower();
        const prev = left;
        left = (x) => prev(x) * r(x);
      } else if (peek() === '/') {
        pos++;
        const r = parsePower();
        const prev = left;
        left = (x) => prev(x) / r(x);
      } else {
        break;
      }
    }
    return left;
  }

  function parsePower() {
    let base = parseUnary();
    skipWs();
    if (peek() === '^') {
      pos++;
      const exp = parsePower();
      return (x) => Math.pow(base(x), exp(x));
    }
    return base;
  }

  function parseUnary() {
    skipWs();
    if (peek() === '-') {
      pos++;
      const inner = parseUnary();
      return (x) => -inner(x);
    }
    if (peek() === '+') {
      pos++;
      return parseUnary();
    }
    return parsePrimary();
  }

  const FUNCS = {
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    asin: Math.asin,
    acos: Math.acos,
    atan: Math.atan,
    sinh: Math.sinh,
    cosh: Math.cosh,
    tanh: Math.tanh,
    exp: Math.exp,
    log: Math.log,
    ln: Math.log,
    log10: Math.log10,
    log2: Math.log2,
    sqrt: Math.sqrt,
    abs: Math.abs,
    floor: Math.floor,
    ceil: Math.ceil
  };

  function parsePrimary() {
    skipWs();
    if (peek() === '(') {
      pos++;
      const inner = parseExpr();
      skipWs();
      if (peek() !== ')') throw new Error(`Expected ')' in expression "${src}"`);
      pos++;
      return inner;
    }

    const numMatch = src.slice(pos).match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
    if (numMatch) {
      pos += numMatch[0].length;
      const val = parseFloat(numMatch[0]);
      return () => val;
    }

    const idMatch = src.slice(pos).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (idMatch) {
      const name = idMatch[0].toLowerCase();
      pos += idMatch[0].length;
      skipWs();
      if (peek() === '(') {
        const fn = FUNCS[name];
        if (!fn) throw new Error(`Unsupported function "${name}"`);
        pos++;
        const arg = parseExpr();
        skipWs();
        if (peek() !== ')') throw new Error(`Expected ')' after ${name}(...)`);
        pos++;
        return (x) => fn(arg(x));
      }
      if (name === 'x' || name === 't') return (x) => x;
      if (name === 'pi') return () => Math.PI;
      if (name === 'e') return () => Math.E;
      throw new Error(`Unknown identifier "${name}" in equation "${src}"`);
    }

    throw new Error(`Unexpected token near "${src.slice(pos, pos + 8)}" in equation "${src}"`);
  }

  const fn = parseExpr();
  skipWs();
  if (pos < src.length) {
    throw new Error(`Unexpected trailing characters "${src.slice(pos)}" in equation "${src}"`);
  }
  return fn;
}

/**
 * Create a chart whiteboard element from either data series or math equations.
 */
function buildChartElement(spec = {}) {
  const palette = ['#2563eb', '#059669', '#e11d48', '#7c3aed', '#d97706'];
  const series = [];

  if (Array.isArray(spec.equations) && spec.equations.length) {
    const xMin = Number.isFinite(spec.xMin) ? spec.xMin : -6;
    const xMax = Number.isFinite(spec.xMax) ? spec.xMax : 6;
    const samples = Number.isFinite(spec.samples) ? Math.max(20, Math.min(400, spec.samples)) : 120;

    spec.equations.forEach((eq, idx) => {
      const expr = typeof eq === 'string' ? eq : eq.expression;
      const cleaned = String(expr || '').replace(/^\s*[yf]\s*\(?[xt]?\)?\s*=\s*/i, '');
      const fn = compileMathExpression(cleaned);
      const pts = [];
      for (let i = 0; i <= samples; i++) {
        const x = xMin + ((xMax - xMin) * i) / samples;
        const y = fn(x);
        if (Number.isFinite(y) && Math.abs(y) < 1e6) {
          pts.push({ x, y });
        }
      }
      series.push({
        label: (typeof eq === 'object' && eq.label) || expr,
        color: (typeof eq === 'object' && eq.color) || palette[idx % palette.length],
        points: pts
      });
    });
  } else if (Array.isArray(spec.series) && spec.series.length) {
    spec.series.forEach((s, idx) => {
      const pts = (s.points || []).map((p, pi) =>
        Array.isArray(p) ? { x: Number(p[0]), y: Number(p[1]) } : (typeof p === 'number' ? { x: pi, y: p } : { x: Number(p.x), y: Number(p.y) })
      );
      series.push({
        label: s.label || `Series ${idx + 1}`,
        color: s.color || palette[idx % palette.length],
        points: pts
      });
    });
  } else {
    throw new Error('Provide either "equations" or "series" to create a chart.');
  }

  return {
    id: genId('el'),
    type: 'chart',
    chartType: spec.chartType || 'line',
    title: spec.title || '',
    x: Number.isFinite(spec.x) ? spec.x : 100,
    y: Number.isFinite(spec.y) ? spec.y : 100,
    w: Number.isFinite(spec.w) ? spec.w : 460,
    h: Number.isFinite(spec.h) ? spec.h : 280,
    series,
    ...(Number.isFinite(spec.xMin) ? { minX: spec.xMin } : {}),
    ...(Number.isFinite(spec.xMax) ? { maxX: spec.xMax } : {}),
    ...(Number.isFinite(spec.yMin) ? { minY: spec.yMin } : {}),
    ...(Number.isFinite(spec.yMax) ? { maxY: spec.yMax } : {})
  };
}

module.exports = {
  compileMathExpression,
  buildChartElement
};
