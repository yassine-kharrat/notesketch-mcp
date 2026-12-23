# Security Model

Verified by `tests/security.test.js` (`npm test`, 11/11 tests passing).

## 1. SSRF Prevention & DNS Rebinding Protection (`lib/assets.js`)
When `add_image` or `import_pdf_slides` fetches a remote URL:
- **Protocol & Credential Check**: Only `http://` and `https://` URLs without embedded `username:password` are accepted.
- **Hostname & IP Filtering**: Blocks `localhost`, `.localhost`, `.local`, `.internal`, IPv4 loopback (`127.0.0.0/8`), RFC1918 private networks (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), carrier-grade NAT (`100.64.0.0/10`), link-local & cloud metadata (`169.254.0.0/16`), multicast/reserved blocks, IPv6 `::1`, ULA (`fc00::/7`), and link-local (`fe80::/10`) — including IPv4-mapped IPv6 (`::ffff:127.0.0.1`).
- **DNS Pinning (Eliminates TOCTOU Rebinding)**: `resolveSafeRemoteTarget` resolves `dns.lookup(host, { all: true })` once, verifies every returned IP is public, and `requestPinnedTarget` passes a custom `lookup` callback to `http.request`/`https.request` so the TCP socket connects directly to the exact already-validated IP address.
- **Manual Redirect Re-Validation & Size Caps**: `redirect: 'manual'` is handled explicitly (max 3 hops), re-validating every redirect target before connecting, and streams are aborted above `10 MB` (images) or `30 MB` (PDFs).
- **Content Sniffing**: `detectImageTypeFromMagic` verifies PNG/JPEG/GIF/WEBP/SVG magic bytes before writing to `data/assets/`.

## 2. Local Browser Isolation (`server.js`)
Because the local server runs on `127.0.0.1:3456`:
- **Host Header Check**: Rejects non-loopback `Host` headers (`403`) to prevent DNS rebinding from external sites.
- **Cross-Origin API Blocking**: Rejects `OPTIONS` preflights and any `/api/*` request with `Sec-Fetch-Site: cross-site` or a non-matching/external `Origin` (`403 Forbidden`), ensuring another open browser tab cannot read or mutate your notes.
- **Security Headers**: Responses include `X-Content-Type-Options: nosniff` and `X-Frame-Options: DENY`.

## 3. File Path Restrictions (`lib/assets.js`, `server.js`)
- `resolveAllowedPdfPath` canonicalizes `filePath` via `fs.realpathSync` (defeating symlink/traversal escapes), requires `.pdf`, and restricts local imports to `process.cwd()`, `~/Downloads`, `~/Documents`, and `~/Desktop` (configurable via `NOTESKETCH_ALLOWED_PDF_DIRS`).
- Static and `/assets/` file routes verify containment with `path.relative` (`isInsideDir`).
