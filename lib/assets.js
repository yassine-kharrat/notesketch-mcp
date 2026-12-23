const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const dns = require('node:dns').promises;
const crypto = require('node:crypto');
const { createCanvas, loadImage } = require('@napi-rs/canvas');

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_PDF_BYTES = 30 * 1024 * 1024;
const MAX_REDIRECTS = 3;

const ALLOWED_IMAGE_MIMES = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/gif', '.gif'],
  ['image/webp', '.webp'],
  ['image/svg+xml', '.svg']
]);

function genId(prefix = 'img') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function isInsideDir(baseDir, targetPath) {
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function inCidr4(ipInt, baseStr, maskBits) {
  const baseInt = ipv4ToInt(baseStr);
  if (baseInt === null) return false;
  const mask = maskBits === 0 ? 0 : (~((1 << (32 - maskBits)) - 1)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function isPrivateOrReservedIp(ip) {
  if (!ip) return true;
  let clean = String(ip).trim().toLowerCase();
  if (clean.startsWith('::ffff:')) {
    clean = clean.slice(7);
  }

  if (net.isIPv4(clean)) {
    const n = ipv4ToInt(clean);
    if (n === null) return true;
    const blockedRanges = [
      ['0.0.0.0', 8],       // "This" network
      ['10.0.0.0', 8],      // Private RFC1918
      ['100.64.0.0', 10],   // Carrier-grade NAT RFC6598
      ['127.0.0.0', 8],     // Loopback
      ['169.254.0.0', 16],  // Link-local & AWS/GCP metadata (169.254.169.254)
      ['172.16.0.0', 12],   // Private RFC1918
      ['192.0.0.0', 24],    // IETF protocol assignments
      ['192.0.2.0', 24],    // TEST-NET-1
      ['192.168.0.0', 16],  // Private RFC1918
      ['198.18.0.0', 15],   // Benchmarking
      ['198.51.100.0', 24], // TEST-NET-2
      ['203.0.113.0', 24],  // TEST-NET-3
      ['224.0.0.0', 4],     // Multicast
      ['240.0.0.0', 4]      // Reserved / Broadcast
    ];
    return blockedRanges.some(([base, bits]) => inCidr4(n, base, bits));
  }

  if (net.isIPv6(clean)) {
    const bare = clean.split('%')[0];
    if (bare === '::' || bare === '::1') return true;
    if (bare.startsWith('fc') || bare.startsWith('fd')) return true; // Unique local fc00::/7
    if (/^fe[89ab]/.test(bare)) return true; // Link-local fe80::/10
    if (bare.startsWith('ff')) return true; // Multicast ff00::/8
    return false;
  }

  return true;
}

async function resolveSafeRemoteTarget(rawUrl, options = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are rejected.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const lookupFn = typeof options.lookupFn === 'function'
    ? options.lookupFn
    : (h) => dns.lookup(h, { all: true });

  if (options.allowPrivateFetch === true) {
    if (net.isIP(host)) {
      return { parsed, ip: host, family: net.isIP(host), hostname: host };
    }
    const recs = await lookupFn(host);
    const first = recs && recs[0];
    if (!first) throw new Error(`No DNS records found for host: ${host}`);
    return { parsed, ip: first.address, family: first.family || net.isIP(first.address) || 4, hostname: host };
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error(`Blocked SSRF target hostname: ${host}`);
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`Blocked SSRF private/reserved IP: ${host}`);
    }
    return { parsed, ip: host, family: net.isIP(host), hostname: host };
  }

  let records;
  try {
    records = await lookupFn(host);
  } catch (err) {
    throw new Error(`Failed to resolve host ${host}: ${err.message}`);
  }
  if (!records || !records.length) {
    throw new Error(`No DNS records found for host: ${host}`);
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`Blocked SSRF target (${host} resolved to private/reserved IP ${rec.address})`);
    }
  }
  const chosen = records[0];
  return {
    parsed,
    ip: chosen.address,
    family: chosen.family || net.isIP(chosen.address) || 4,
    hostname: host
  };
}

async function assertSafeRemoteUrl(rawUrl, options = {}) {
  const target = await resolveSafeRemoteTarget(rawUrl, options);
  return target.parsed;
}

function requestPinnedTarget(target, maxBytes) {
  return new Promise((resolve, reject) => {
    const { parsed, ip, family, hostname } = target;
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const reqPath = `${parsed.pathname || '/'}${parsed.search || ''}`;

    let settled = false;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = transport.request({
      host: parsed.hostname,
      hostname: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : (isHttps ? 443 : 80),
      path: reqPath,
      method: 'GET',
      headers: {
        Host: parsed.host,
        'User-Agent': 'NoteSketch-Asset-Fetcher/1.0'
      },
      // Pin socket to the exact validated IP address (eliminates DNS rebinding TOCTOU)
      lookup: (_h, opts, cb) => {
        if (opts && opts.all) {
          cb(null, [{ address: ip, family }]);
        } else {
          cb(null, ip, family);
        }
      },
      ...(isHttps ? { servername: hostname } : {})
    }, (res) => {
      const status = res.statusCode || 0;
      const contentLen = Number(res.headers['content-length']);
      if (Number.isFinite(contentLen) && contentLen > maxBytes) {
        req.destroy();
        return finishErr(new Error(`Remote file exceeds max allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`));
      }

      if (status >= 300 && status < 400) {
        res.resume();
        settled = true;
        return resolve({ status, headers: res.headers, buffer: Buffer.alloc(0) });
      }

      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          req.destroy();
          return finishErr(new Error(`Remote file exceeds max allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`));
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (settled) return;
        settled = true;
        resolve({ status, headers: res.headers, buffer: Buffer.concat(chunks) });
      });
      res.on('error', finishErr);
    });

    req.setTimeout(15000, () => {
      req.destroy(new Error('Remote request timed out after 15s.'));
    });
    req.on('error', finishErr);
    req.end();
  });
}

async function safeFetchBuffer(rawUrl, maxBytes, options = {}) {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = await resolveSafeRemoteTarget(currentUrl, options);
    const res = await requestPinnedTarget(target, maxBytes);

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.location;
      if (!loc) throw new Error(`Redirect (${res.status}) missing Location header.`);
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Failed to fetch remote resource (HTTP ${res.status})`);
    }

    return {
      buffer: res.buffer,
      contentType: res.headers['content-type'],
      finalUrl: currentUrl,
      connectedIp: target.ip
    };
  }
  throw new Error(`Too many redirects (max ${MAX_REDIRECTS}).`);
}

function getDefaultAllowedPdfDirs() {
  const custom = process.env.NOTESKETCH_ALLOWED_PDF_DIRS || process.env.NOTING_ALLOWED_PDF_DIRS;
  if (custom) {
    return custom.split(path.delimiter).filter(Boolean);
  }
  const home = os.homedir();
  return [
    process.cwd(),
    path.join(home, 'Downloads'),
    path.join(home, 'Documents'),
    path.join(home, 'Desktop')
  ];
}

function resolveAllowedPdfPath(filePath, options = {}) {
  const raw = String(filePath || '').trim();
  if (!raw) throw new Error('PDF filePath cannot be empty.');
  const resolved = path.resolve(raw);
  if (!fs.existsSync(resolved)) {
    throw new Error(`PDF file not found: ${filePath}`);
  }
  const canonical = fs.realpathSync(resolved);
  const stat = fs.statSync(canonical);
  if (!stat.isFile()) {
    throw new Error('PDF filePath must point to a regular file.');
  }
  if (path.extname(canonical).toLowerCase() !== '.pdf') {
    throw new Error('Only .pdf files can be imported.');
  }

  const allowedDirs = Array.isArray(options.allowedPdfDirs) && options.allowedPdfDirs.length
    ? options.allowedPdfDirs
    : getDefaultAllowedPdfDirs();

  const permitted = allowedDirs.some((dir) => {
    try {
      const canonicalDir = fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir);
      return isInsideDir(canonicalDir, canonical);
    } catch {
      return false;
    }
  });

  if (!permitted) {
    throw new Error('Blocked PDF import path: file must reside inside workspace, Downloads, Documents, or Desktop.');
  }

  return canonical;
}

function detectImageTypeFromMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  const head = buf.subarray(0, 256).toString('utf8').trimStart();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return 'image/svg+xml';
  }
  return null;
}

async function readImageDimensions(buf, mime) {
  if (mime === 'image/svg+xml') {
    const text = buf.toString('utf8');
    const wm = text.match(/\bwidth="(\d+)/);
    const hm = text.match(/\bheight="(\d+)/);
    return { width: wm ? Number(wm[1]) : 360, height: hm ? Number(hm[1]) : 220 };
  }
  try {
    const img = await loadImage(buf);
    return { width: img.width, height: img.height };
  } catch {
    return { width: 420, height: 280 };
  }
}

async function saveValidatedImageBuffer(buf, declaredMime, assetsDir, sourceUrl = null) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new Error('Image payload is empty.');
  }
  if (buf.length > MAX_IMAGE_BYTES) {
    throw new Error(`Image exceeds max allowed size of ${MAX_IMAGE_BYTES / (1024 * 1024)} MB.`);
  }
  const sniffed = detectImageTypeFromMagic(buf);
  const normalizedDeclared = declaredMime ? declaredMime.split(';')[0].trim().toLowerCase() : null;
  const mime = sniffed || (ALLOWED_IMAGE_MIMES.has(normalizedDeclared) ? normalizedDeclared : null);
  if (!mime || !ALLOWED_IMAGE_MIMES.has(mime)) {
    throw new Error(`Unsupported or invalid image type (${normalizedDeclared || 'unknown'}). Allowed: PNG, JPEG, GIF, WEBP, SVG.`);
  }

  fs.mkdirSync(assetsDir, { recursive: true });
  const ext = ALLOWED_IMAGE_MIMES.get(mime);
  const filename = `${genId('img')}${ext}`;
  fs.writeFileSync(path.join(assetsDir, filename), buf);
  const dims = await readImageDimensions(buf, mime);

  return {
    url: `/assets/${filename}`,
    filename,
    mime,
    size: buf.length,
    width: dims.width,
    height: dims.height,
    ...(sourceUrl ? { sourceUrl } : {})
  };
}

async function storeImageFromInput({ dataUrl, base64, mimeType, imageUrl }, assetsDir, options = {}) {
  if (typeof dataUrl === 'string' && dataUrl.trim()) {
    const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/is);
    if (!m) throw new Error('Invalid base64 dataUrl.');
    const buf = Buffer.from(m[2], 'base64');
    return saveValidatedImageBuffer(buf, m[1], assetsDir, null);
  }
  if (typeof base64 === 'string' && base64.trim()) {
    const buf = Buffer.from(base64, 'base64');
    return saveValidatedImageBuffer(buf, mimeType || null, assetsDir, null);
  }
  if (typeof imageUrl === 'string' && imageUrl.trim()) {
    const fetched = await safeFetchBuffer(imageUrl, MAX_IMAGE_BYTES, options);
    return saveValidatedImageBuffer(fetched.buffer, fetched.contentType, assetsDir, imageUrl);
  }
  throw new Error('Provide dataUrl, base64, or imageUrl.');
}

class NodeCanvasFactory {
  create(width, height) {
    const canvas = createCanvas(width, height);
    return { canvas, context: canvas.getContext('2d') };
  }
  reset(canvasAndContext, width, height) {
    canvasAndContext.canvas.width = width;
    canvasAndContext.canvas.height = height;
  }
  destroy(canvasAndContext) {
    canvasAndContext.canvas.width = 0;
    canvasAndContext.canvas.height = 0;
  }
  getNoAlphaContext(canvas) {
    return canvas.getContext('2d');
  }
}

/**
 * Import a PDF (from restricted local path, dataUrl, or SSRF-checked URL), store it, extract slide text, and render pages to PNGs.
 */
async function importPdfSlides({ filePath, dataUrl, pdfUrl, title, maxPages = 25 }, assetsDir, options = {}) {
  let buf;
  let sourceName = title || 'lecture-slides.pdf';

  if (typeof dataUrl === 'string' && dataUrl.trim()) {
    const m = dataUrl.match(/^data:application\/pdf;base64,(.+)$/is);
    if (!m) throw new Error('Invalid PDF base64 dataUrl.');
    buf = Buffer.from(m[1], 'base64');
  } else if (typeof filePath === 'string' && filePath.trim()) {
    const safePath = resolveAllowedPdfPath(filePath, options);
    buf = fs.readFileSync(safePath);
    sourceName = title || path.basename(safePath);
  } else if (typeof pdfUrl === 'string' && pdfUrl.trim()) {
    const fetched = await safeFetchBuffer(pdfUrl, MAX_PDF_BYTES, options);
    buf = fetched.buffer;
    sourceName = title || path.basename(new URL(fetched.finalUrl).pathname) || 'slides.pdf';
  } else {
    throw new Error('Provide filePath, dataUrl, or pdfUrl for PDF import.');
  }

  if (buf.length > MAX_PDF_BYTES) {
    throw new Error(`PDF exceeds max size of ${MAX_PDF_BYTES / (1024 * 1024)} MB.`);
  }
  if (buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('File is not a valid PDF document.');
  }

  fs.mkdirSync(assetsDir, { recursive: true });
  const pdfFilename = `${genId('pdf')}.pdf`;
  fs.writeFileSync(path.join(assetsDir, pdfFilename), buf);

  const pdfjs = await import('../node_modules/pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buf),
    CanvasFactory: NodeCanvasFactory,
    disableFontFace: true,
    useSystemFonts: true
  });
  const doc = await loadingTask.promise;
  const pageCount = Math.min(doc.numPages, Math.max(1, Number(maxPages) || 25));
  const slides = [];

  for (let p = 1; p <= pageCount; p++) {
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale: 1.5 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport }).promise;
    const pngBuf = canvas.toBuffer('image/png');
    const slideImgName = `${genId('slide')}.png`;
    fs.writeFileSync(path.join(assetsDir, slideImgName), pngBuf);

    const tc = await page.getTextContent();
    const pageText = (tc.items || []).map((item) => item.str || '').join(' ').replace(/\s+/g, ' ').trim();

    slides.push({
      id: genId('sld'),
      title: `${sourceName} — Page ${p}`,
      sourceName,
      pdfUrl: `/assets/${pdfFilename}`,
      pageNumber: p,
      imageUrl: `/assets/${slideImgName}`,
      width: canvas.width,
      height: canvas.height,
      text: pageText
    });
  }

  return {
    pdfUrl: `/assets/${pdfFilename}`,
    sourceName,
    totalPages: doc.numPages,
    importedPages: slides.length,
    slides
  };
}

module.exports = {
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
  isInsideDir,
  isPrivateOrReservedIp,
  assertSafeRemoteUrl,
  resolveSafeRemoteTarget,
  safeFetchBuffer,
  resolveAllowedPdfPath,
  storeImageFromInput,
  importPdfSlides
};
