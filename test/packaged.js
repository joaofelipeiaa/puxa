// Checks the app built in dist/: its own files convert an image, and its window stays open.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

// GitHub shows ::error:: lines on the run's page.
function fail(title, output) {
  console.error(`::error::${`${title}\n${output}`.slice(-3000).replace(/%/g, '%25').replace(/\r?\n/g, '%0A')}`);
  process.exit(1);
}

const dist = path.join(__dirname, '..', 'dist');
const folder = fs.readdirSync(dist).find((d) => /^(win-unpacked|linux-unpacked|mac)/.test(d) && fs.statSync(path.join(dist, d)).isDirectory());
const [exe, resources] = {
  win32: ['Puxa.exe', 'resources'],
  linux: ['puxa', 'resources'],
  darwin: ['Puxa.app/Contents/MacOS/Puxa', 'Puxa.app/Contents/Resources'],
}[process.platform].map((p) => path.join(dist, folder, p));

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'puxa-dist-'));
fs.copyFileSync(path.join(__dirname, '..', 'build', 'icon.png'), path.join(work, 'icon.png'));
const code = `require(${JSON.stringify(path.join(resources, 'app.asar', 'src', 'main', 'convert.js'))})
  .convert({ file: ${JSON.stringify(path.join(work, 'icon.png'))}, target: 'jpg', tempDir: ${JSON.stringify(path.join(work, 't'))} })
  .then((f) => console.log('converted', f), (e) => { console.error(e); process.exit(1); })`;
try {
  console.log(execFileSync(exe, ['-e', code], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', stdio: 'pipe' }).trim());
} catch (e) {
  fail('the packaged app could not convert', `${e.message}\n${e.stderr}`);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const flags = [`--user-data-dir=${path.join(work, 'data')}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
const child = spawn(exe, flags, { env, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { output += d; });
child.on('error', (e) => fail('the app did not start', String(e)));
child.on('exit', (status, signal) => fail(`the app closed by itself: ${status} ${signal}`, output));
setTimeout(() => {
  child.removeAllListeners('exit');
  child.on('exit', () => { console.log('window stayed open'); fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  child.kill();
}, 8000);
