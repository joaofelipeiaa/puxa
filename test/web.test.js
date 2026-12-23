const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { createServer, safeName } = require('../src/web/server');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puxa-web-test-'));
const out = path.join(dir, 'out');
fs.mkdirSync(out);
const { server, jobs } = createServer({ dataDir: path.join(dir, 'data'), workDir: path.join(dir, 'work') });
let base;
test.before(async () => { await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
const post = (url, body, headers = { 'x-puxa': '1' }) => fetch(base + url, { method: 'POST', headers, body });
const api = async (name, ...args) => (await post(`/api/${name}`, JSON.stringify(args))).json();

test('serves the page and nothing outside it', async () => {
  assert.match(await (await fetch(base)).text(), /web-bridge\.js/);
  assert.equal((await fetch(`${base}/logo.svg`)).headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/server.js', '/api/state']) assert.equal((await fetch(base + p)).status, 404, p);
});

test('refuses other sites', async () => {
  assert.equal((await post('/api/state', '[]', {})).status, 403);
  assert.equal((await post('/upload?name=a.png', 'x', {})).status, 403);
  const status = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: server.address().port, headers: { host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(status, 403);
  const preflight = await fetch(`${base}/api/state`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);
  assert.equal((await post('/api/constructor', '[]')).status, 403);
});

test('cleans file names', () => {
  assert.equal(safeName('..\\..\\Windows\\a.png'), 'a.png');
  assert.equal(safeName('../x/a:b?.png'), 'a_b_.png');
  assert.equal(safeName('CON.png'), '_CON.png');
  assert.equal(safeName('férias na praia.jpeg'), 'férias na praia.jpeg');
});

test('uploads, converts into the chosen folder and cleans up', async () => {
  assert.equal(await api('set-folder', 'relative'), null);
  assert.equal(await api('set-folder', path.join(dir, 'missing')), null);
  assert.equal(await api('set-folder', out), out);
  assert.equal((await post('/upload?name=virus.exe', 'x')).status, 415);
  const png = await sharp({ create: { width: 30, height: 20, channels: 3, background: 'red' } }).png().toBuffer();
  assert.equal((await post(`/upload?name=${encodeURIComponent('férias.png')}`, png)).status, 200);
  const [job] = jobs.list();
  assert.equal(job.title, 'férias.png');
  assert.equal(JSON.stringify(job).includes(dir), false);
  await api('start', job.id, 'webp');
  while (!['done', 'error'].includes(jobs.list()[0].state)) await new Promise((r) => setTimeout(r, 30));
  assert.equal((await sharp(fs.readFileSync(path.join(out, 'férias.webp'))).metadata()).width, 30);
  await api('remove', job.id);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'work', 'in')), []);
  assert.equal(await api('add-text', '--exec calc'), 0);
});

test('refuses a part that ends before it starts', async () => {
  await post('/upload?name=a.wav', 'x');
  const { id } = jobs.list()[0];
  await api('start', id, 'mp3', { from: 9, to: 5 });
  assert.equal(jobs.list()[0].error, 'range');
  await api('remove', id);
});
