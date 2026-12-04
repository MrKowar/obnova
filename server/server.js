// Обнова — сервер на ПК: раздаёт интерфейс, хранит базу и синхронизирует телефон по Wi-Fi.
// Без внешних зависимостей. Запуск: node server/server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.OBNOVA_PORT || 5577);
const ROOT = path.join(__dirname, '..');
const APP_DIR = path.join(ROOT, 'app');
const DATA_DIR = process.env.OBNOVA_DATA || path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- база ----------
let db;
function loadDb() {
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    db = null;
  }
  if (!db || typeof db !== 'object') db = {};
  db.rev = db.rev || 0;
  db.records = db.records || {};
  db.serverId = db.serverId || crypto.randomBytes(8).toString('hex');
  db.token = db.token || makeToken();
  // резервная копия при каждом старте
  if (fs.existsSync(DB_FILE)) {
    try { fs.copyFileSync(DB_FILE, DB_FILE + '.bak'); } catch {}
  }
  saveNow();
}
function makeToken() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const b of crypto.randomBytes(6)) s += abc[b % abc.length];
  return s;
}
let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}
function saveNow() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
}

function lanIps() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
  }
  // домашние сети в начало
  return out.sort((a, b) => (b.startsWith('192.168.') ? 1 : 0) - (a.startsWith('192.168.') ? 1 : 0));
}

// ---------- http ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

function isLocal(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}
function authed(req) {
  if (isLocal(req)) return true;
  const t = String(req.headers['x-obnova-token'] || '').trim().toUpperCase();
  return t && t === db.token;
}
function send(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBody(req, limit = 80 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Слишком большой запрос')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('Плохой JSON')); }
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/ping') {
    return send(res, 200, { ok: true, name: 'obnova', serverId: db.serverId, authed: !!authed(req), build: BUILD });
  }
  if (url.pathname === '/api/shutdown' && req.method === 'POST') {
    if (!isLocal(req)) return send(res, 403, { error: 'Только с этого ПК' });
    send(res, 200, { ok: true });
    clearTimeout(saveTimer);
    saveNow();
    setTimeout(() => process.exit(0), 100);
    return;
  }
  if (url.pathname === '/api/pairing') {
    if (!isLocal(req)) return send(res, 403, { error: 'Только с этого ПК' });
    return send(res, 200, { ips: lanIps(), port: PORT, token: db.token });
  }
  if (!authed(req)) return send(res, 401, { error: 'Неверный код доступа' });

  if (url.pathname === '/api/sync' && req.method === 'POST') {
    const body = await readBody(req);
    const lastRev = Number(body.lastRev) || 0;
    const changes = Array.isArray(body.changes) ? body.changes : [];
    for (const r of changes) {
      if (!r || typeof r.id !== 'string') continue;
      const cur = db.records[r.id];
      if (cur && (cur.updatedAt || 0) > (r.updatedAt || 0)) continue; // на сервере новее
      db.rev += 1;
      const clean = { ...r };
      delete clean.dirty;
      clean._rev = db.rev;
      db.records[r.id] = clean;
    }
    if (changes.length) saveSoon();
    const fresh = body.serverId !== db.serverId;
    const records = Object.values(db.records).filter((r) => fresh || r._rev > lastRev);
    return send(res, 200, { rev: db.rev, serverId: db.serverId, records });
  }

  if (url.pathname === '/api/ai' && req.method === 'POST') {
    const { baseUrl, apiKey, path: p, body } = await readBody(req);
    if (!baseUrl) return send(res, 400, { error: 'Не указан адрес API' });
    const target = String(baseUrl).replace(/\/+$/, '') + (p || '/chat/completions');
    try {
      const r = await fetch(target, {
        method: body ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (apiKey || '') },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      res.writeHead(r.status, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(text);
    } catch (e) {
      return send(res, 502, { error: 'Нет связи с API: ' + e.message });
    }
  }

  if (url.pathname === '/api/export-file' && req.method === 'POST') {
    if (!isLocal(req)) return send(res, 403, { error: 'Только с этого ПК' });
    const { name, content } = await readBody(req);
    const dir = path.join(ROOT, 'Документы');
    fs.mkdirSync(dir, { recursive: true });
    const safe = String(name || 'document').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120) || 'document';
    const file = path.join(dir, safe.endsWith('.md') ? safe : safe + '.md');
    fs.writeFileSync(file, String(content || ''), 'utf8');
    return send(res, 200, { ok: true, file });
  }

  if (url.pathname.startsWith('/api/project/')) {
    if (!isLocal(req)) return send(res, 403, { error: 'Папки проектов доступны только на ПК' });
    const body = req.method === 'POST' ? await readBody(req) : {};
    if (url.pathname === '/api/project/pick-folder') return send(res, 200, { dir: await pickFolder() });
    const dir = path.resolve(String(body.dir || ''));
    if (!body.dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return send(res, 400, { error: 'Папка не найдена: ' + (body.dir || '') });
    if (url.pathname === '/api/project/scan') return send(res, 200, scanProject(dir));
    if (url.pathname === '/api/project/files') {
      const files = [];
      let total = 0;
      for (const rel of (body.paths || []).slice(0, 12)) {
        const file = path.resolve(dir, String(rel));
        if (!file.startsWith(dir + path.sep) || isSecret(file) || !fs.existsSync(file)) continue;
        let content = fs.readFileSync(file, 'utf8');
        const cap = Math.min(30000, 70000 - total);
        if (cap <= 1000) break;
        if (content.length > cap) content = content.slice(0, cap) + '\n/* …файл обрезан… */';
        total += content.length;
        files.push({ path: rel, content });
      }
      return send(res, 200, { files });
    }
    if (url.pathname === '/api/project/write') {
      const out = path.join(dir, 'docs', 'obnova');
      fs.mkdirSync(out, { recursive: true });
      const safe = String(body.name || 'document').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120);
      const file = path.join(out, safe);
      fs.writeFileSync(file, String(body.content || ''), 'utf8');
      return send(res, 200, { ok: true, file });
    }
  }

  return send(res, 404, { error: 'Нет такого метода' });
}

// ---------- папки проектов ----------
const IGNORE_DIRS = new Set(['node_modules', '.git', '.svn', 'build', '.gradle', '.idea', '.vs', '.vscode', 'dist', 'out', '.next', '.nuxt',
  '.expo', 'Pods', 'DerivedData', '.dart_tool', 'venv', '.venv', '__pycache__', 'bin', 'obj', '.cxx', 'intermediates', 'generated',
  'coverage', 'target', 'vendor', '.kotlin', 'captures', 'release', 'debug', '.cache', 'tmp', 'temp', 'graphify-out']);
const CODE_EXT = new Set(['.kt', '.kts', '.java', '.xml', '.gradle', '.js', '.jsx', '.ts', '.tsx', '.vue', '.svelte', '.dart', '.swift',
  '.py', '.cs', '.html', '.css', '.scss', '.less', '.json', '.md', '.yaml', '.yml', '.toml', '.go', '.rs', '.php', '.rb', '.sql', '.txt']);
function isSecret(file) {
  const b = path.basename(file).toLowerCase();
  return b.startsWith('.env') || b === 'local.properties' || b === 'google-services.json' || b === 'googleservice-info.plist' ||
    /keystore|\.jks$|secret|credential|\.pem$|\.key$|\.p12$/.test(b);
}
function scanProject(root) {
  const files = [];
  (function walk(dir, depth) {
    if (depth > 14 || files.length > 6000) return;
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (IGNORE_DIRS.has(e.name) || (e.name.startsWith('.') && e.name !== '.github')) continue;
        if (full.replace(/\\/g, '/').includes('/src/main/assets/public')) continue; // копия веб-части Capacitor
        walk(full, depth + 1);
      } else if (CODE_EXT.has(path.extname(e.name).toLowerCase()) && !isSecret(full)) {
        let size = 0;
        try { size = fs.statSync(full).size; } catch {}
        if (size > 400000) continue;
        files.push({ rel: path.relative(root, full).replace(/\\/g, '/'), size });
      }
    }
  })(root, 0);
  files.sort((a, b) => a.rel.localeCompare(b.rel));

  const score = (rel) => {
    const b = path.basename(rel).toLowerCase();
    const r = rel.toLowerCase();
    if (/(^|\/)(package\.json|pubspec\.yaml|settings\.gradle(\.kts)?|build\.gradle(\.kts)?|androidmanifest\.xml|app\.json|capacitor\.config\.\w+|requirements\.txt|pyproject\.toml|podfile|readme\.md|libs\.versions\.toml)$/.test(r)) return 100 - r.split('/').length;
    if (/(colou?rs?|theme|themes|typography|type|styles?|dimens|shape|tokens?|palette|tailwind\.config)\.(kt|xml|ts|js|dart|swift|css|scss|json)$/.test(b)) return 90;
    if (/(global|index|app|main|variables)\.(css|scss)$/.test(b)) return 80;
    if (/^(mainactivity|app|main|navgraph|navigation|appnavigation|router|routes)\.(kt|java|tsx|jsx|ts|js|dart|swift)$/.test(b)) return 70;
    return 0;
  };
  const keys = files.map((f) => ({ ...f, s: score(f.rel) })).filter((f) => f.s > 0).sort((a, b) => b.s - a.s).slice(0, 30);
  const keyFiles = [];
  let total = 0;
  for (const f of keys) {
    if (total > 90000) break;
    let content = '';
    try { content = fs.readFileSync(path.join(root, f.rel), 'utf8'); } catch { continue; }
    if (f.rel.endsWith('package-lock.json')) continue;
    if (content.length > 9000) content = content.slice(0, 9000) + '\n…(обрезано)';
    total += content.length;
    keyFiles.push({ path: f.rel, content });
  }
  const screens = files.map((f) => f.rel).filter((r) =>
    /(Screen|Activity|Fragment|Page|View|Dialog|Sheet)\.(kt|java|tsx|jsx|dart|swift|vue)$/.test(r) || /\/(screens|pages|views)\/[^/]+\.(tsx|jsx|vue|dart|kt)$/i.test(r));
  return {
    dir: root,
    name: path.basename(root),
    count: files.length,
    tree: files.slice(0, 2500).map((f) => f.rel).join('\n'),
    screens,
    keyFiles,
  };
}
function pickFolder() {
  const ps = `Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$f = New-Object System.Windows.Forms.FolderBrowserDialog
$f.Description = 'Выберите папку вашего приложения'
$f.ShowNewFolderButton = $false
$o = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }
if ($f.ShowDialog($o) -eq 'OK') { $f.SelectedPath }`;
  const enc = Buffer.from(ps, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    require('child_process').execFile('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', enc], { windowsHide: false, timeout: 600000 },
      (err, stdout) => resolve(err ? '' : String(stdout).trim()));
  });
}

function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(APP_DIR, p));
  if (!file.startsWith(APP_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type, x-obnova-token, authorization');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return serveStatic(req, res, url);
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

// «версия» кода сервера — меняется при каждом обновлении файла
const BUILD = String(fs.statSync(__filename).mtimeMs);
let retried = false;
server.on('error', async (e) => {
  if (e.code === 'EADDRINUSE' && !retried) {
    retried = true;
    // уже запущена — если это старая версия, просим её завершиться и занимаем порт
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/ping`);
      const j = await r.json();
      if (j.build === BUILD) { console.log('Обнова уже запущена на порту ' + PORT); process.exit(0); }
      await fetch(`http://127.0.0.1:${PORT}/api/shutdown`, { method: 'POST' }).catch(() => {});
    } catch {}
    await new Promise((r) => setTimeout(r, 800));
    server.listen(PORT, '0.0.0.0');
    return;
  }
  if (e.code === 'EADDRINUSE') { console.log('Порт ' + PORT + ' занят'); process.exit(0); }
  throw e;
});

loadDb();
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Обнова запущена: http://localhost:${PORT}`);
  for (const ip of lanIps()) console.log(`  для телефона: http://${ip}:${PORT}`);
  console.log(`  код доступа: ${db.token}`);
});
