const path = require('node:path');
const { spawn, exec } = require('node:child_process');

const PORT = Number(process.env.PORT) || 3456;
const HOST = process.env.HOST || '127.0.0.1';
const URL = `http://${HOST}:${PORT}`;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function isServerUp() {
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 800);
    const res = await fetch(`${URL}/api/notes`, { signal: controller.signal });
    clearTimeout(t);
    return res.ok;
  } catch {
    return false;
  }
}

function openBrowser(targetUrl) {
  if (process.platform === 'win32') {
    exec(`start "" "${targetUrl}"`);
  } else if (process.platform === 'darwin') {
    exec(`open "${targetUrl}"`);
  } else {
    exec(`xdg-open "${targetUrl}"`);
  }
}

(async () => {
  if (!(await isServerUp())) {
    const serverPath = path.join(__dirname, 'server.js');
    const child = spawn(process.execPath, [serverPath], {
      cwd: __dirname,
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.unref();

    for (let i = 0; i < 25; i++) {
      await sleep(150);
      if (await isServerUp()) break;
    }
  }
  openBrowser(URL);
})();
