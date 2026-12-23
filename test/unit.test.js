const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const sharp = require('sharp');
const { Tools, parseSums, ffmpegFiles, bin } = require('../src/main/tools');
const { extractUrls, formatArgs, cutArgs, stamp, pickSubtitle, errorFrom, progressTracker } = require('../src/main/download');
const { convert, describe, steadyRate } = require('../src/main/convert');
const { cleanRange } = require('../src/main/jobs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puxa-test-'));
const at = (n) => path.join(dir, n);
const tools = new Tools(at('tools'));
const go = (file, target, signal, onProgress = () => {}) => convert({ file, target, tempDir: at('work'), getFfmpeg: () => tools.ffmpeg() }, signal, onProgress);
const probe = async (file) => JSON.parse(execFileSync(bin(await tools.ffmpeg(), 'ffprobe'),
  ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'json', file])).streams.map((s) => s.codec_name);
const make = async (args) => execFileSync(bin(await tools.ffmpeg(), 'ffmpeg'), ['-v', 'error', '-y', ...args]);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('finds links and ignores everything else', () => {
  assert.deepEqual(extractUrls('oi https://a.com/x\nhttps://b.com/y https://a.com/x'), ['https://a.com/x', 'https://b.com/y']);
  assert.deepEqual(extractUrls('--exec calc file:///c:/x javascript:1'), []);
});

test('rejects unknown formats', () => assert.throws(() => formatArgs('--exec')));

test('checks the chosen part', () => {
  assert.deepEqual(cleanRange({ from: 5, to: 9 }), { from: 5, to: 9 });
  assert.deepEqual(cleanRange(undefined), { from: 0, to: 0 });
  assert.deepEqual(cleanRange({ from: '--exec', to: Infinity }), { from: 0, to: 0 });
  assert.equal(cleanRange({ from: 9, to: 5 }), null);
  assert.ok(cutArgs('best', { from: 5 }).includes('*5-inf'));
  assert.equal(cutArgs('mp3', { from: 5, to: 9 }).includes('--force-keyframes-at-cuts'), false);
  assert.deepEqual([stamp(9), stamp(130.5), stamp(3600)], ['9s', '2m10.5s', '1h0m0s']);
});

test('picks subtitles in the spoken language', () => {
  const auto = { en: [], 'pt-orig': [], pt: [] };
  assert.deepEqual(pickSubtitle({ language: 'pt', subtitles: { en: [], 'pt-BR': [] }, automatic_captions: auto }), { lang: 'pt-BR', auto: false });
  assert.deepEqual(pickSubtitle({ language: 'pt-BR', subtitles: { en: [] }, automatic_captions: auto }), { lang: 'pt-orig', auto: true });
  assert.deepEqual(pickSubtitle({ subtitles: { fr: [], live_chat: [] } }), { lang: 'fr', auto: false });
  assert.equal(pickSubtitle({ subtitles: { live_chat: [] } }), null);
});

test('chooses a steady frame rate', () => {
  const rate = (avg, base) => steadyRate({ avg_frame_rate: avg, r_frame_rate: base });
  assert.equal(rate('30000/1001', '30000/1001'), '30000/1001');
  assert.equal(rate('2987/100', '30/1'), '30');
  assert.equal(rate('52/1', '60/1'), '60');
  assert.equal(rate('2990/100', '90000/1'), '30000/1001');
  assert.equal(rate('0/0', '0/0'), '30');
});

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

test('makes a file that is ready to edit', async () => {
  // 30 fps for one second, then 10 fps, with two sound tracks as OBS records.
  await make(['-f', 'lavfi', '-i', 'testsrc=d=3:s=161x121:r=30', '-f', 'lavfi', '-i', 'sine=d=3:r=44100', '-f', 'lavfi', '-i', 'sine=f=900:d=3:r=44100',
    '-map', '0', '-map', '1', '-map', '2', '-vf', "select='lt(t,1)+not(mod(n,3))'", '-fps_mode', 'vfr', '-c:v', 'libx264', '-c:a', 'aac', at('celular.mp4')]);
  const out = await go(at('celular.mp4'), 'edit');
  assert.equal(path.basename(out), 'celular edit.mov');
  const { streams, packets } = JSON.parse(execFileSync(bin(await tools.ffmpeg(), 'ffprobe'),
    ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,duration,pix_fmt:packet=stream_index,pts_time', '-of', 'json', out], { maxBuffer: 1 << 26 }));
  assert.deepEqual(streams.map((s) => s.codec_name), ['h264', 'pcm_s16le', 'pcm_s16le']);
  assert.equal(streams[1].sample_rate, '48000');
  assert.ok(Math.abs(streams[0].duration - streams[1].duration) < 0.1);
  const times = packets.filter((p) => p.stream_index === 0).map((p) => Number(p.pts_time)).sort((a, b) => a - b);
  const steps = times.slice(1).map((t, i) => t - times[i]);
  assert.ok(Math.max(...steps) - Math.min(...steps) < 0.001);
});

test('cuts a part and takes a picture at a time', async () => {
  // The brightness rises with time, so a picture tells when it was taken.
  await make(['-f', 'lavfi', '-i', 'color=black:s=64x48:r=10:d=6,format=yuv420p,geq=lum=16+30*floor(T):cb=128:cr=128', '-f', 'lavfi', '-i', 'sine=d=6', '-c:v', 'libx264', '-g', '600', at('longo.mp4')]);
  const cut = (target, range) => convert({ file: at('longo.mp4'), target, range, tempDir: at('work'), getFfmpeg: () => tools.ffmpeg() }, undefined, () => {});
  const length = async (f) => Number(execFileSync(bin(await tools.ffmpeg(), 'ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]));
  for (const target of ['mkv', 'edit', 'wav']) assert.ok(Math.abs(await length(await cut(target, { from: 2, to: 4 })) - 2) < 0.15, target);
  const light = async (f) => (await sharp(f).stats()).channels[0].mean;
  const [two, four] = [await light(await cut('frame', { from: 2.5 })), await light(await cut('frame', { from: 4.5 }))];
  assert.ok(Math.abs(two - 70) < 5 && Math.abs(four - 140) < 5, `${two} ${four}`);
  await assert.rejects(cut('frame', { from: 9 }), { code: 'range' });
});

test('maps HDR to normal brightness', async () => {
  await make(['-f', 'lavfi', '-i', 'testsrc=d=1:s=160x120:r=10', '-vf', 'format=yuv420p10le', '-c:v', 'libx265', '-x265-params', 'log-level=error',
    '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc', at('iphone.mov')]);
  assert.deepEqual(await probe(await go(at('iphone.mov'), 'edit')), ['h264']);
  assert.equal((await sharp(await go(at('iphone.mov'), 'frame')).metadata()).width, 160);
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

test('knows where to get FFmpeg on every system', () => {
  assert.equal(ffmpegFiles('win32', 'x64')[0].name, 'ffmpeg-master-latest-win64-gpl-shared.zip');
  assert.equal(ffmpegFiles('linux', 'x64')[0].name, 'ffmpeg-master-latest-linux64-gpl.tar.xz');
  assert.equal(ffmpegFiles('linux', 'arm64')[0].name, 'ffmpeg-master-latest-linuxarm64-gpl.tar.xz');
  for (const arch of ['arm64', 'x64']) for (const f of ffmpegFiles('darwin', arch)) assert.match(f.sha256, /^[0-9a-f]{64}$/);
});

test('installs FFmpeg from an archive and refuses a wrong checksum', async () => {
  const root = at('zip/build/bin');
  fs.mkdirSync(root, { recursive: true });
  for (const f of ['ffmpeg', 'ffprobe']) fs.writeFileSync(bin(root, f), f);
  const windows = process.platform === 'win32';
  const name = windows ? 'build.zip' : 'build.tar.gz';
  execFileSync(windows ? 'C:\\Windows\\System32\\tar.exe' : 'tar', [windows ? '-acf' : '-czf', at(name), '-C', at('zip'), 'build']);
  const body = fs.readFileSync(at(name));
  let sum = crypto.createHash('sha256').update(body).digest('hex');
  assert.equal(parseSums(`${sum}  ${name}\n`, name), sum);
  const server = http.createServer((q, r) => r.end(q.url.endsWith('sha256') ? `${sum}  ${name}\n` : body)).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const files = [{ url: `http://127.0.0.1:${server.address().port}`, name }];
  const where = await new Tools(at('tools2')).installFfmpeg(files);
  assert.deepEqual(fs.readdirSync(where).sort(), ['ffmpeg', 'ffprobe'].map((f) => path.basename(bin('', f))));
  sum = '0'.repeat(64);
  await assert.rejects(new Tools(at('tools3')).installFfmpeg(files), { code: 'checksum' });
  assert.deepEqual(fs.readdirSync(at('tools3')), []);
  server.closeAllConnections(); server.close();
});
