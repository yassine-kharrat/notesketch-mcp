const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { createAppServer } = require('../server.js');
const { assertSafeRemoteUrl, safeFetchBuffer, resolveAllowedPdfPath, isPrivateOrReservedIp } = require('../lib/assets.js');

test('Security: SSRF protection blocks localhost, private ranges, cloud metadata, and redirects to internal IPs', async () => {
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateOrReservedIp(ip), true, `Expected ${ip} to be blocked`);
  }
  assert.equal(isPrivateOrReservedIp('93.184.216.34'), false);

  for (const badUrl of [
    'http://127.0.0.1:3456/secret.png',
    'http://localhost/admin.png',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/internal.png',
    'http://192.168.1.50/cam.jpg',
    'http://[::1]:8080/a.png',
    'file:///etc/passwd',
    'http://user:pass@example.com/a.png'
  ]) {
    await assert.rejects(() => assertSafeRemoteUrl(badUrl), /Blocked|Only http|Invalid|credentials/);
  }
});

test('Security: API blocks cross-origin browser requests, preflights, DNS rebinding hosts, and SSRF over HTTP', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'notesketch-sec-'));
  const { server } = createAppServer({ dataDir: tmpData });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Third-party website Origin blocked (403)
    const evilOriginRes = await fetch(`${baseUrl}/api/notes`, {
      headers: { Origin: 'https://evil-site.example' }
    });
    assert.equal(evilOriginRes.status, 403);

    // 2. Cross-site Sec-Fetch-Site blocked (403)
    const crossSiteRes = await fetch(`${baseUrl}/api/notes`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' }
    });
    assert.equal(crossSiteRes.status, 403);

    // 3. OPTIONS preflight blocked (403)
    const preflightRes = await fetch(`${baseUrl}/api/notes`, { method: 'OPTIONS' });
    assert.equal(preflightRes.status, 403);

    // 4. Same-origin localhost request succeeds (200)
    const localRes = await fetch(`${baseUrl}/api/notes`, {
      headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' }
    });
    assert.equal(localRes.status, 200);

    // 5. DNS rebinding / invalid Host header blocked via raw socket
    const hostRejectStatus = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: '/api/notes',
        headers: { Host: `attacker.com:${port}` }
      }, (res) => resolve(res.statusCode));
      req.on('error', reject);
      req.end();
    });
    assert.equal(hostRejectStatus, 403);

    // 6. POST /api/assets rejects SSRF internal URL
    const ssrfRes = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageUrl: `http://127.0.0.1:${port}/favicon.ico` })
    });
    assert.equal(ssrfRes.status, 400);
    const ssrfJson = await ssrfRes.json();
    assert.match(ssrfJson.error, /Blocked SSRF/);
  } finally {
    server.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Security: PDF import restricts file paths to allowed directories and .pdf extension', () => {
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notesketch-outside-'));
  const allowedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notesketch-allowed-'));
  try {
    const outsidePdf = path.join(outsideDir, 'secret.pdf');
    fs.writeFileSync(outsidePdf, '%PDF-1.4\n');
    const badExt = path.join(allowedDir, 'notes.txt');
    fs.writeFileSync(badExt, 'hello');
    const goodPdf = path.join(allowedDir, 'lecture.pdf');
    fs.writeFileSync(goodPdf, '%PDF-1.4\n');

    assert.throws(
      () => resolveAllowedPdfPath(outsidePdf, { allowedPdfDirs: [allowedDir] }),
      /Blocked PDF import path/
    );
    assert.throws(
      () => resolveAllowedPdfPath(badExt, { allowedPdfDirs: [allowedDir] }),
      /Only \.pdf files/
    );
    const resolved = resolveAllowedPdfPath(goodPdf, { allowedPdfDirs: [allowedDir] });
    assert.equal(resolved, fs.realpathSync(goodPdf));
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true });
    fs.rmSync(allowedDir, { recursive: true, force: true });
  }
});

test('Security: safeFetchBuffer pins the validated IP on socket connect (prevents DNS rebinding TOCTOU)', async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;

  try {
    // Simulate a DNS rebinding lookupFn: 1st call returns 127.0.0.1 (allowed only under allowPrivateFetch),
    // 2nd call would return an unreachable/different IP — proving socket uses the pinned 1st-call IP and never re-queries DNS.
    let lookupCalls = 0;
    const lookupFn = async () => {
      lookupCalls++;
      if (lookupCalls === 1) return [{ address: '127.0.0.1', family: 4 }];
      return [{ address: '10.255.255.1', family: 4 }];
    };

    const res = await safeFetchBuffer(`http://rebind.test.example:${port}/img.png`, 1024 * 1024, {
      allowPrivateFetch: true,
      lookupFn
    });
    assert.equal(lookupCalls, 1, 'DNS lookup must happen only once per hop');
    assert.equal(res.connectedIp, '127.0.0.1');
    assert.ok(res.buffer.length > 0);
  } finally {
    srv.close();
  }
});
