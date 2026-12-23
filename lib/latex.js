const { mathjax } = require('mathjax-full/js/mathjax.js');
const { TeX } = require('mathjax-full/js/input/tex.js');
const { SVG } = require('mathjax-full/js/output/svg.js');
const { liteAdaptor } = require('mathjax-full/js/adaptors/liteAdaptor.js');
const { RegisterHTMLHandler } = require('mathjax-full/js/handlers/html.js');
const { AllPackages } = require('mathjax-full/js/input/tex/AllPackages.js');

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);

const texInput = new TeX({ packages: AllPackages });
const svgOutput = new SVG({ fontCache: 'none' });
const mathDoc = mathjax.document('', { InputJax: texInput, OutputJax: svgOutput });

function parseExDimension(attrVal, fallbackEx) {
  if (!attrVal) return fallbackEx;
  const m = String(attrVal).match(/^([\d.]+)/);
  return m ? parseFloat(m[1]) : fallbackEx;
}

/**
 * Render a LaTeX expression to a standalone SVG string with pixel dimensions.
 */
function renderLatexToSvg(tex, options = {}) {
  const source = String(tex || '').trim();
  if (!source) {
    throw new Error('LaTeX expression cannot be empty.');
  }
  const display = options.display !== false;
  const fontSize = Number.isFinite(options.fontSize) ? Math.max(12, Math.min(64, options.fontSize)) : 20;
  const color = options.color || '#1e293b';

  const node = mathDoc.convert(source, { display });
  const rawHtml = adaptor.innerHTML(node);

  // Extract width/height in "ex" from MathJax <svg ...>
  const widthMatch = rawHtml.match(/\bwidth="([^"]+)"/);
  const heightMatch = rawHtml.match(/\bheight="([^"]+)"/);
  const exPx = fontSize * 0.52;
  const wPx = Math.max(24, Math.ceil(parseExDimension(widthMatch && widthMatch[1], 4) * exPx));
  const hPx = Math.max(20, Math.ceil(parseExDimension(heightMatch && heightMatch[1], 2) * exPx));

  let styledSvg = rawHtml
    .replace(/\bwidth="[^"]+"/, `width="${wPx}"`)
    .replace(/\bheight="[^"]+"/, `height="${hPx}"`);

  if (/<svg\b[^>]*\bstyle="/.test(styledSvg)) {
    styledSvg = styledSvg.replace(/(<svg\b[^>]*\bstyle=")([^"]*)"/, `$1color:${color};$2"`);
  } else {
    styledSvg = styledSvg.replace(/<svg\b/, `<svg style="color:${color}"`);
  }

  return {
    svg: styledSvg,
    width: wPx,
    height: hPx,
    tex: source
  };
}

module.exports = {
  renderLatexToSvg
};
