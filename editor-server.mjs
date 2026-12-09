import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_PATH = path.join(__dirname, 'site-config.json');
const INDEX_HTML_PATH = path.join(__dirname, 'index.html');
const INDEX_BACKUP_PATH = path.join(__dirname, 'index.html.bak');
const SERVER_VERSION = 2;
const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
let idleTimer = null;

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    process.exit(0);
  }, IDLE_TIMEOUT_MS);
  idleTimer.unref();
}

async function safeWriteFile(targetPath, content) {
  const tmpPath = `${targetPath}.tmp`;
  try {
    await fs.writeFile(tmpPath, content, 'utf8');
    await fs.rename(tmpPath, targetPath);
  } catch {
    try {
      await fs.unlink(tmpPath);
    } catch {}
    await fs.writeFile(targetPath, content, 'utf8');
  }
}

async function safeBackupFile(srcPath, bakPath) {
  try {
    const current = await fs.readFile(srcPath, 'utf8');
    await fs.writeFile(bakPath, current, 'utf8');
    return true;
  } catch {
    return false;
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

const BLOCKED_SEGMENTS = new Set(['.git', '.env', '.dev.vars', '.wrangler', 'node_modules']);

function jsonResponse(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function validateConfig(cfg) {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    return '設定データ全体はオブジェクトである必要があります。';
  }
  if (!Array.isArray(cfg.plans) || cfg.plans.length === 0) {
    return '基本プラン（plans）は1件以上必要です。';
  }
  for (const plan of cfg.plans) {
    if (!plan || typeof plan.name !== 'string' || !Number.isFinite(Number(plan.price))) {
      return '各プランには名前と数値の価格が必要です。';
    }
  }
  if (cfg.options !== undefined && !Array.isArray(cfg.options)) {
    return 'オプション（options）の形式が不正です。';
  }
  return null;
}

function createEditorServer() {
  return http.createServer(async (req, res) => {
    resetIdleTimer();
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (req.method === 'GET' && pathname === '/__editor/ping') {
      jsonResponse(res, 200, { ok: true, mode: 'local-editor', version: SERVER_VERSION });
      return;
    }

    if (req.method === 'POST' && pathname === '/__editor/shutdown') {
      jsonResponse(res, 200, { ok: true });
      setTimeout(() => process.exit(0), 80).unref();
      return;
    }

    if (req.method === 'POST' && pathname === '/__editor/save-config') {
      try {
        const parsed = await readJsonBody(req);
        const validationError = validateConfig(parsed);
        if (validationError) {
          jsonResponse(res, 400, { ok: false, error: validationError });
          return;
        }
        const formatted = JSON.stringify(parsed, null, 2) + '\n';
        await safeWriteFile(CONFIG_PATH, formatted);
        jsonResponse(res, 200, { ok: true, savedAt: new Date().toISOString() });
      } catch (err) {
        jsonResponse(res, 400, { ok: false, error: err?.message || '保存に失敗しました' });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/__editor/html') {
      try {
        const html = await fs.readFile(INDEX_HTML_PATH, 'utf8');
        let hasBackup = false;
        try {
          await fs.access(INDEX_BACKUP_PATH);
          hasBackup = true;
        } catch {
          hasBackup = false;
        }
        jsonResponse(res, 200, { ok: true, html, hasBackup });
      } catch (err) {
        jsonResponse(res, 500, { ok: false, error: err?.message || 'index.html の読み込みに失敗しました' });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/__editor/save-html') {
      try {
        const body = await readJsonBody(req, 10 * 1024 * 1024);
        const html = body?.html;
        if (typeof html !== 'string' || !/<html[\s>]/i.test(html) || !/<\/html>/i.test(html)) {
          jsonResponse(res, 400, { ok: false, error: '有効な HTML（<html>〜</html>）ではありません。' });
          return;
        }
        const hasBackup = await safeBackupFile(INDEX_HTML_PATH, INDEX_BACKUP_PATH);
        await safeWriteFile(INDEX_HTML_PATH, html);
        jsonResponse(res, 200, { ok: true, savedAt: new Date().toISOString(), hasBackup });
      } catch (err) {
        jsonResponse(res, 400, { ok: false, error: err?.message || 'index.html の保存に失敗しました' });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/__editor/restore-html-backup') {
      try {
        await fs.access(INDEX_BACKUP_PATH);
        const backupHtml = await fs.readFile(INDEX_BACKUP_PATH, 'utf8');
        await safeWriteFile(INDEX_HTML_PATH, backupHtml);
        jsonResponse(res, 200, { ok: true, html: backupHtml });
      } catch (err) {
        jsonResponse(res, 404, { ok: false, error: '復元可能なバックアップ（index.html.bak）が見つかりません。' });
      }
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      jsonResponse(res, 405, { ok: false, error: 'Method Not Allowed' });
      return;
    }

    const relPath = pathname === '/' ? 'studio-editor.html' : pathname.replace(/^\/+/, '');
    const normalized = path.normalize(relPath);
    if (normalized.startsWith('..') || path.isAbsolute(normalized)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    const segments = normalized.split(path.sep);
    if (segments.some((s) => BLOCKED_SEGMENTS.has(s) || s.startsWith('.env'))) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    const absPath = path.join(__dirname, normalized);
    if (!absPath.startsWith(__dirname)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    try {
      const stat = await fs.stat(absPath);
      if (!stat.isFile()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(absPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const content = await fs.readFile(absPath);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch {
      res.writeHead(404);
      res.end('Not Found');
    }
  });
}

function openUrlInBrowser(url) {
  if (process.platform === 'win32') {
    execFile('cmd.exe', ['/c', 'start', '', url], { windowsHide: true });
  } else if (process.platform === 'darwin') {
    execFile('open', [url]);
  } else {
    execFile('xdg-open', [url]);
  }
}

async function probeRunningServer(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/__editor/ping`, {
      signal: AbortSignal.timeout(600),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function startServer() {
  const shouldOpenBrowser = process.argv.includes('--open');
  const forcedPort = Number(process.env.EDITOR_PORT);
  const startPort = forcedPort || 8788;
  const maxPort = forcedPort || 8798;

  for (let port = startPort; port <= maxPort; port++) {
    const server = createEditorServer();
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      });

      resetIdleTimer();
      const editorUrl = `http://127.0.0.1:${port}/studio-editor.html`;
      console.log(`KS Studio Editor running at ${editorUrl}`);

      if (shouldOpenBrowser) {
        openUrlInBrowser(editorUrl);
      }
      return;
    } catch (err) {
      if (err?.code === 'EADDRINUSE') {
        const info = await probeRunningServer(port);
        if (info && info.mode === 'local-editor' && info.version === SERVER_VERSION) {
          if (shouldOpenBrowser) {
            openUrlInBrowser(`http://127.0.0.1:${port}/studio-editor.html`);
            await new Promise((r) => setTimeout(r, 400));
          }
          return;
        }
        if (port === maxPort) {
          console.error('利用可能なポートが見つかりませんでした。');
          process.exit(1);
        }
        continue;
      }
      console.error('サーバー起動に失敗しました:', err);
      process.exit(1);
    }
  }
}

startServer();
