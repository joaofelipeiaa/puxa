const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const sharp = require('sharp');
const { Tools, parseSums, FFMPEG_ZIP } = require('../src/main/tools');
const { extractUrls, formatArgs, errorFrom, progressTracker } = require('../src/main/download');
const { convert, describe } = require('../src/main/convert');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puxa-test-'));
const at = (n) => path.join(dir, n);
const tools = new Tools(at('tools'));
const go = (file, target, signal, onProgress = () => {}) => convert({ file, target, tempDir: at('work'), getFfmpeg: () => tools.ffmpeg() }, signal, onProgress);
const probe = async (file) => JSON.parse(execFileSync(path.join(await tools.ffmpeg(), 'ffprobe.exe'),
  ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'json', file])).streams.map((s) => s.codec_name);
const make = async (args) => execFileSync(path.join(await tools.ffmpeg(), 'ffmpeg.exe'), ['-v', 'error', '-y', ...args]);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('finds links and ignores everything else', () => {
  assert.deepEqual(extractUrls('oi https://a.com/x\nhttps://b.com/y https://a.com/x'), ['https://a.com/x', 'https://b.com/y']);
  assert.deepEqual(extractUrls('--exec calc file:///c:/x javascript:1'), []);
});

test('rejects unknown formats', () => assert.throws(() => formatArgs('--exec')));

test('explains yt-dlp errors', () => {
  assert.equal(errorFrom('ERROR: Unsupported URL: https://x').code, 'unsupported');
  assert.equal(errorFrom("ERROR: Sign in to confirm you're not a bot").code, 'blocked');
  assert.equal(errorFrom('ERROR: Private video').code, 'private');
  assert.equal(errorFrom('ERROR: Video unavailable').code, 'unavailable');
});

test('progress never goes backwards between video and audio', () => {
  const seen = [];
  const track = progressTracker('best', (p) => seen.push(p.progress));
  for (const l of ['PUXA|50|100|NA|1|1', 'PUXA|100|100|NA|1|0', 'PUXA|1|10|NA|1|1', 'PUXA|10|10|NA|1|0']) track(l);
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
});

test('JPEG to JPG copies the exact bytes', async () => {
  await sharp({ create: { width: 40, height: 30, channels: 3, background: 'red' } }).jpeg().toFile(at('foto.jpeg'));
  const out = await go(at('foto.jpeg'), 'jpg');
  assert.equal(path.basename(out), 'foto.jpg');
  assert.deepEqual(fs.readFileSync(out), fs.readFileSync(at('foto.jpeg')));
  assert.equal(path.basename(await go(at('foto.jpeg'), 'jpg')), 'foto (1).jpg');
});

test('converts images to every target', async () => {
  await sharp({ create: { width: 41, height: 31, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 0.5 } } }).png().toFile(at('ação.png'));
  for (const target of describe('a.png').targets) {
    const meta = await sharp(await go(at('ação.png'), target)).metadata();
    assert.deepEqual([meta.width, meta.height], [41, 31], target);
  }
  await make(['-i', at('ação.png'), at('velho.bmp')]);
  assert.equal((await sharp(await go(at('velho.bmp'), 'png')).metadata()).format, 'png');
});

test('converts video and audio', async () => {
  await make(['-f', 'lavfi', '-i', 'testsrc=d=2:s=161x121:r=10', '-f', 'lavfi', '-i', 'sine=d=2', '-c:v', 'mpeg4', '-c:a', 'libmp3lame', at('clip.avi')]);
  const want = { mp4: ['h264', 'aac'], mkv: ['h264', 'aac'], mov: ['h264', 'aac'], webm: ['vp9', 'opus'], mp3: ['mp3'], m4a: ['aac'], wav: ['pcm_s16le'] };
  for (const [target, codecs] of Object.entries(want)) assert.deepEqual(await probe(await go(at('clip.avi'), target)), codecs, target);
  for (const target of ['flac', 'ogg']) assert.equal((await probe(await go(at('clip.mp3'), target))).length, 1);
});

test('reports silent video, bad files and canceling', async () => {
  await make(['-f', 'lavfi', '-i', 'testsrc=d=20:s=1280x720', '-c:v', 'mpeg4', at('mudo.avi')]);
  await assert.rejects(go(at('mudo.avi'), 'mp3'), { code: 'noaudio' });
  fs.writeFileSync(at('ruim.png'), 'not an image');
  await assert.rejects(go(at('ruim.png'), 'jpg'), { code: 'convert' });
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 300);
  await assert.rejects(go(at('mudo.avi'), 'webm', abort.signal), { code: 'canceled' });
  assert.equal(fs.existsSync(at('mudo.webm')), false);
  assert.deepEqual(fs.readdirSync(at('work')), []);
});

test('installs FFmpeg from a zip and refuses a wrong checksum', async () => {
  const root = at('zip/build/bin');
  fs.mkdirSync(root, { recursive: true });
  for (const f of ['ffmpeg.exe', 'ffprobe.exe']) fs.writeFileSync(path.join(root, f), f);
  execFileSync('C:\\Windows\\System32\\tar.exe', ['-a', '-cf', at(FFMPEG_ZIP), '-C', at('zip'), 'build']);
  const body = fs.readFileSync(at(FFMPEG_ZIP));
  let sum = crypto.createHash('sha256').update(body).digest('hex');
  assert.equal(parseSums(`${sum}  ${FFMPEG_ZIP}\n`, FFMPEG_ZIP), sum);
  const server = http.createServer((q, r) => r.end(q.url.endsWith('sha256') ? `${sum}  ${FFMPEG_ZIP}\n` : body)).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const fresh = new Tools(at('tools2'));
  const where = await fresh.installFfmpeg(base);
  assert.deepEqual(fs.readdirSync(where).sort(), ['ffmpeg.exe', 'ffprobe.exe']);
  sum = '0'.repeat(64);
  await assert.rejects(new Tools(at('tools3')).installFfmpeg(base), { code: 'checksum' });
  assert.deepEqual(fs.readdirSync(at('tools3')), []);
  server.closeAllConnections(); server.close();
});
