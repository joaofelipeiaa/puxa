#!/usr/bin/env node
// Puxa in the browser: a server only this computer can reach, using the same engine as the app.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { Tools } = require('../main/tools');
const { Jobs } = require('../main/jobs');
const { describe } = require('../main/convert');
const { version } = require('../../package.json');

const PORT = Number(process.env.PUXA_PORT) || 4747;
const RENDERER = path.join(__dirname, '..', 'renderer');
const PAGES = {
  '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'], '/i18n.js': ['i18n.js', 'text/javascript'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
  '/web-bridge.js': ['web-bridge.js', 'text/javascript'],
};
const pt = Intl.DateTimeFormat().resolvedOptions().locale.startsWith('pt');
const say = (a, b) => console.log(pt ? a : b);

const isFolder = (dir) => typeof dir === 'string' && path.isAbsolute(dir) && !!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory();

// Keeps the user's file name but drops anything Windows would read as a path or device.
function safeName(name) {
  const base = path.win32.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length).slice(0, 80).replace(/^(con|prn|aux|nul|com\d|lpt\d)$/i, '_$1');
  return `${stem || 'arquivo'}${ext}`;
}

// Linux names the Downloads folder in the user's language.
function downloadsDir() {
  if (process.platform === 'linux') {
    try {
      const config = fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'user-dirs.dirs'), 'utf8');
      const dir = config.match(/^XDG_DOWNLOAD_DIR="(.+)"/m)?.[1].replace('$HOME', os.homedir());
      if (isFolder(dir)) return dir;
    } catch { /* not set */ }
  }
  return path.join(os.homedir(), 'Downloads');
}

function launch(command, args, options) {
  spawn(command, args, { stdio: 'ignore', detached: process.platform !== 'win32', ...options }).on('error', () => {}).unref();
}

function reveal(file) {
  if (process.platform === 'win32') launch('explorer.exe', [`/select,"${file}"`], { windowsVerbatimArguments: true });
  else if (process.platform === 'darwin') launch('open', ['-R', file]);
  else launch('xdg-open', [path.dirname(file)]);
}

function createServer({ dataDir, workDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const settingsFile = path.join(dataDir, 'settings.json');
  const uploads = path.join(workDir, 'in');
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { /* defaults */ }
  const save = (change) => { settings = { ...settings, ...change }; fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2)); };
  const downloads = downloadsDir();
  const outDir = () => [settings.outDir, downloads].find(isFolder) || os.homedir();

  const streams = new Set();
  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const emit = (event, data) => { for (const res of streams) send(res, event, data); };
  const jobs = new Jobs({
    tools: new Tools(path.join(dataDir, 'tools'), (s) => emit('tool', s)),
    tempDir: path.join(workDir, 'out'),
    getOutDir: outDir,
    getConvertDir: outDir,
    onRemove: (job) => { if (job.file) fs.promises.rm(path.dirname(job.file), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); },
    emit,
  });

  const actions = {
    state: () => ({ lang: settings.lang || (pt ? 'pt' : 'en'), outDir: outDir(), version }),
    'add-text': (text) => jobs.addText(String(text)),
    'set-lang': (l) => save({ lang: l === 'pt' ? 'pt' : 'en' }),
    'set-folder': (typed) => { const dir = String(typed).replace(/^~(?=$|\/)/, os.homedir()); if (!isFolder(dir)) return null; save({ outDir: path.normalize(dir) }); return outDir(); },
    start: (id, choice, range) => jobs.start(id, choice, range),
    cancel: (id) => jobs.cancel(id),
    remove: (id) => jobs.remove(id),
    reveal: (id) => {
      const file = jobs.output(id);
      if (file) reveal(file);
    },
  };

  async function readJson(req) {
    let body = '';
    for await (const chunk of req.setEncoding('utf8')) {
      body += chunk;
      if (body.length > 1e6) throw new Error('too large');
    }
    return JSON.parse(body || '[]');
  }

  async function upload(req, res, name) {
    const clean = safeName(name);
    if (!describe(clean)) { res.writeHead(415, { connection: 'close' }).end(); return; }
    const dir = path.join(uploads, crypto.randomUUID().slice(0, 8));
    const file = path.join(dir, clean);
    await fs.promises.mkdir(dir, { recursive: true });
    try {
      await pipeline(req, fs.createWriteStream(file));
      jobs.addFiles([file]);
      res.end('true');
    } catch (e) {
      await fs.promises.rm(dir, { recursive: true, force: true });
      throw e;
    }
  }

  const server = http.createServer(async (req, res) => {
    const { port } = server.address();
    // Websites you visit can reach 127.0.0.1 too. The Host check stops DNS rebinding, and the
    // custom header cannot be sent from another site without permission we never give.
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) { res.writeHead(403).end(); return; }
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (req.method === 'GET' && Object.hasOwn(PAGES, url.pathname)) {
        const [file, type] = PAGES[url.pathname];
        res.setHeader('Content-Type', `${type}; charset=utf-8`);
        res.end(await fs.promises.readFile(path.join(RENDERER, file)));
      } else if (req.method === 'GET' && url.pathname === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        send(res, 'snapshot', jobs.list());
        streams.add(res);
        res.on('close', () => streams.delete(res));
      } else if (req.method === 'POST' && req.headers['x-puxa'] === '1' && url.pathname === '/upload') {
        await upload(req, res, url.searchParams.get('name') || '');
      } else if (req.method === 'POST' && req.headers['x-puxa'] === '1' && Object.hasOwn(actions, url.pathname.slice(5)) && url.pathname.startsWith('/api/')) {
        const args = await readJson(req);
        if (!Array.isArray(args)) throw new Error('bad request');
        const result = await actions[url.pathname.slice(5)](...args);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(result ?? null));
      } else {
        res.writeHead(req.method === 'POST' ? 403 : 404).end();
      }
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  server.requestTimeout = 0; // large videos can take a while to copy
  return { server, jobs, streams };
}

function openBrowser(url) {
  if (process.env.PUXA_NO_OPEN) return;
  if (process.platform === 'win32') launch('rundll32.exe', ['url.dll,FileProtocolHandler', url]);
  else launch(process.platform === 'darwin' ? 'open' : 'xdg-open', [url]);
}

function main() {
  if (!['win32', 'darwin', 'linux'].includes(process.platform)) {
    say('O Puxa funciona no Windows, no macOS e no Linux.', 'Puxa runs on Windows, macOS and Linux.');
    process.exit(1);
  }
  const config = {
    win32: process.env.APPDATA, darwin: path.join(os.homedir(), 'Library', 'Application Support'),
  }[process.platform] || process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const dataDir = process.env.PUXA_DATA || path.join(config, 'Puxa');
  // Short on Windows because of its path limit, private elsewhere.
  const workDir = path.join(process.platform === 'win32' ? os.tmpdir() : dataDir, `puxa-web-${PORT}`);
  const url = `http://127.0.0.1:${PORT}`;
  const { server, jobs, streams } = createServer({ dataDir, workDir });
  server.on('error', async (e) => {
    if (e.code !== 'EADDRINUSE') throw e;
    // A second run just reopens the Puxa that is already there.
    const mine = await fetch(`${url}/api/state`, { method: 'POST', headers: { 'x-puxa': '1' }, body: '[]' })
      .then((r) => r.json()).then((s) => !!s.outDir && s.version).catch(() => false);
    if (mine && mine !== version) {
      say(`O Puxa ${mine} ainda está aberto em outro terminal. Feche com Ctrl+C e rode o comando de novo para usar o ${version}.`,
        `Puxa ${mine} is still open in another terminal. Close it with Ctrl+C and run the command again to use ${version}.`);
      process.exitCode = 1;
      return;
    }
    if (mine) { say(`O Puxa já está aberto em ${url}`, `Puxa is already open at ${url}`); openBrowser(url); return; }
    const other = `${process.platform === 'win32' ? 'set' : 'export'} PUXA_PORT=4848`;
    say(`A porta ${PORT} está ocupada. Defina outra com: ${other}`, `Port ${PORT} is busy. Choose another with: ${other}`);
    process.exitCode = 1;
  });
  server.listen(PORT, '127.0.0.1', () => {
    fs.rmSync(workDir, { recursive: true, force: true }); // leftovers from a crash
    say(`\n  Puxa aberto em ${url}\n  Deixe esta janela aberta. Para fechar, aperte Ctrl+C.\n`,
      `\n  Puxa is open at ${url}\n  Keep this window open. Press Ctrl+C to close it.\n`);
    openBrowser(url);
  });
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    jobs.stopAll();
    for (const res of streams) res.end();
    server.close();
    // Leave time for running downloads to stop before their files are removed.
    setTimeout(() => { try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* next start cleans up */ } process.exit(0); }, 700);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, close);
}

if (require.main === module) main();
module.exports = { createServer, safeName };
