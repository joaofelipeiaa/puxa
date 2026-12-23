const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { PuxaError, bin } = require('./tools');
const run = promisify(execFile);

const KINDS = {
  image: {
    in: ['jpg', 'jpeg', 'jfif', 'png', 'webp', 'avif', 'gif', 'tif', 'tiff', 'svg', 'bmp'],
    out: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'tiff'],
  },
  video: {
    in: ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'wmv', 'flv', 'mpg', 'mpeg', 'ts'],
    out: ['mp4', 'mkv', 'webm', 'mov', 'edit', 'mp3', 'm4a', 'wav', 'frame'],
  },
  audio: {
    in: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma'],
    out: ['mp3', 'm4a', 'wav', 'flac', 'ogg'],
  },
};
const JPEG = ['jpg', 'jpeg', 'jfif'];
const AUDIO_ARGS = {
  mp3: ['-c:a', 'libmp3lame', '-q:a', '0'],
  m4a: ['-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart'],
  wav: ['-c:a', 'pcm_s16le'],
  flac: ['-c:a', 'flac'],
  ogg: ['-c:a', 'libvorbis', '-q:a', '6'],
};

// Choices that are a purpose rather than a file extension.
const PURPOSE = { edit: { ext: 'mov', suffix: ' edit' }, frame: { ext: 'png', suffix: ' frame' } };
const RATES = ['24000/1001', '24', '25', '30000/1001', '30', '50', '60000/1001', '60'];

const extOf = (file) => path.extname(file).slice(1).toLowerCase();

function describe(file) {
  const ext = extOf(file);
  const kind = Object.keys(KINDS).find((k) => KINDS[k].in.includes(ext));
  if (!kind) return null;
  return { kind, ext, targets: KINDS[kind].out.filter((t) => t !== ext) };
}

// Claims a free name, so an existing file is never overwritten.
async function placeOutput(temp, source, target, outDir, suffix = '') {
  const { dir: sourceDir, name } = path.parse(source);
  const dir = outDir || sourceDir;
  for (let n = 0; ; n += 1) {
    const dest = path.join(dir, `${name}${suffix}${n ? ` (${n})` : ''}.${target}`);
    try {
      await fs.promises.copyFile(temp, dest, fs.constants.COPYFILE_EXCL);
      return dest;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
}

const rateValue = (r) => { const [a, b = 1] = String(r || 0).split('/').map(Number); return b ? a / b : 0; };

// Editing programs drift out of sync when the frame rate varies, as in phone and screen recordings.
function steadyRate({ avg_frame_rate: avg, r_frame_rate: base } = {}) {
  const [a, b] = [rateValue(avg), rateValue(base)];
  if (!a) return b > 0 && b <= 240 ? base : '30';
  if (Math.abs(a - b) / a < 0.001) return base;
  const known = RATES.find((r) => Math.abs(rateValue(r) - b) < 0.001);
  if (known && a > b * 0.6 && a < b * 1.02) return known;
  return RATES.find((r) => rateValue(r) >= a * 0.98) || '60';
}

// HDR squeezed into a normal video looks washed out, so its brightness is mapped first.
function sdrFilter(stream) {
  if (!['smpte2084', 'arib-std-b67'].includes(stream?.color_transfer)) return [];
  return ['zscale=t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt709', 'tonemap=hable:desat=0', 'zscale=t=bt709:m=bt709:r=tv'];
}

// H.264 with a steady frame rate, frequent keyframes for smooth scrubbing, and uncompressed 48 kHz sound.
function editArgs(video) {
  const rate = steadyRate(video);
  const filters = [`fps=${rate}:start_time=0`, 'scale=trunc(iw/2)*2:trunc(ih/2)*2', ...sdrFilter(video), 'format=yuv420p'];
  return ['-map', '0:v:0', '-map', '0:a?', '-vf', filters.join(','),
    '-c:v', 'libx264', '-crf', '16', '-preset', 'fast', '-g', String(Math.max(1, Math.round(rateValue(rate) / 2))),
    '-c:a', 'pcm_s16le', '-ar', '48000', '-af', 'aresample=async=1:first_pts=0', '-movflags', '+faststart'];
}

function videoArgs(target, streams, exact) {
  const codec = (type) => streams.find((s) => s.codec_type === type)?.codec_name;
  if (target === 'webm') {
    return ['-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-row-mt', '1', '-cpu-used', '4', '-pix_fmt', 'yuv420p',
      '-c:a', 'libopus', '-b:a', '160k'];
  }
  // Copied video can only be cut at a keyframe, so an exact cut encodes again.
  const video = codec('video') === 'h264' && !exact ? ['-c:v', 'copy']
    : ['-c:v', 'libx264', '-crf', '20', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2'];
  const audio = codec('audio') === 'aac' && !exact ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k'];
  return [...video, ...audio, ...(target === 'mkv' ? [] : ['-movflags', '+faststart'])];
}

function ffmpeg(exe, args, duration, signal, onProgress) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new PuxaError('canceled'));
    const child = spawn(exe, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1', ...args],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    readline.createInterface({ input: child.stdout }).on('line', (l) => {
      const m = l.match(/^out_time_us=(\d+)/);
      if (m && duration) onProgress({ progress: Math.min(m[1] / 1e6 / duration, 0.99) });
    });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr = (stderr + d).slice(-5000); });
    const stop = () => child.kill();
    signal?.addEventListener('abort', stop, { once: true });
    child.on('error', (e) => reject(new PuxaError('tool', String(e))));
    child.on('close', (code) => {
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) reject(new PuxaError('canceled'));
      else if (code) reject(new PuxaError('convert', stderr.trim().split(/\r?\n/).pop()));
      else resolve();
    });
  });
}

async function convertImage(file, target, temp, getFfmpeg) {
  const sharp = require('sharp');
  sharp.cache(false); // otherwise the source file stays locked on Windows
  let input = file;
  if (extOf(file) === 'bmp') { // sharp cannot read BMP
    const dir = await getFfmpeg();
    ({ stdout: input } = await run(bin(dir, 'ffmpeg'),
      ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-'],
      { encoding: 'buffer', maxBuffer: 1 << 30, windowsHide: true }));
  }
  let img = sharp(input, { animated: target === 'webp' }).autoOrient().keepIccProfile();
  if (JPEG.includes(target)) img = img.flatten({ background: '#ffffff' }).jpeg({ quality: 92, mozjpeg: true });
  else if (target === 'png') img = img.png();
  else if (target === 'webp') img = img.webp({ quality: 88 });
  else if (target === 'avif') img = img.avif({ quality: 65 });
  else img = img.tiff({ compression: 'lzw' });
  await img.toFile(temp);
}

async function convert({ file, target, range = {}, outDir, tempDir, getFfmpeg }, signal, onProgress) {
  const about = describe(file);
  if (!about || !about.targets.includes(target)) throw new PuxaError('filetype', extOf(file));
  // Same format under another name: copy the bytes, lose nothing.
  if (JPEG.includes(about.ext) && JPEG.includes(target)) return placeOutput(file, file, target, outDir);

  const { ext, suffix } = PURPOSE[target] || { ext: target, suffix: '' };
  await fs.promises.mkdir(tempDir, { recursive: true });
  const temp = path.join(tempDir, `${crypto.randomUUID().slice(0, 8)}.${ext}`);
  try {
    if (about.kind === 'image') {
      await convertImage(file, target, temp, getFfmpeg);
    } else {
      const dir = await getFfmpeg();
      const { stdout } = await run(bin(dir, 'ffprobe'),
        ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,avg_frame_rate,r_frame_rate,color_transfer', '-of', 'json', file],
        { windowsHide: true });
      const probe = JSON.parse(stdout);
      const streams = probe.streams || [];
      const toAudio = Object.hasOwn(AUDIO_ARGS, target);
      if (toAudio && !streams.some((s) => s.codec_type === 'audio')) throw new PuxaError('noaudio');
      const picture = streams.find((s) => s.codec_type === 'video');
      if (!toAudio && !picture) throw new PuxaError('convert', 'no video stream');
      const total = Number(probe.format?.duration) || 0;
      const { from = 0, to = 0 } = range;
      if (total && from >= total) throw new PuxaError('range');
      const cut = target === 'frame' ? ['-ss', String(from)]
        : [...(from ? ['-ss', String(from)] : []), ...(to ? ['-t', String(to - from)] : [])];
      let args;
      if (toAudio) args = ['-map', '0:a:0', '-vn', ...AUDIO_ARGS[target]];
      else if (target === 'edit') args = editArgs(picture);
      else if (target === 'frame') args = ['-map', '0:v:0', '-frames:v', '1', '-update', '1', '-vf', [...sdrFilter(picture), 'format=rgb24'].join(',')];
      else args = ['-map', '0:v:0', '-map', '0:a:0?', ...videoArgs(target, streams, from || to)];
      const length = (to && total ? Math.min(to, total) : to || total) - from;
      await ffmpeg(bin(dir, 'ffmpeg'), ['-y', ...cut, '-i', file, ...args, temp], length, signal, onProgress);
      // Past the last frame FFmpeg succeeds without writing a picture.
      if (target === 'frame' && !fs.existsSync(temp)) throw new PuxaError('range');
    }
    if (signal?.aborted) throw new PuxaError('canceled');
    return await placeOutput(temp, file, ext, outDir, suffix);
  } catch (e) {
    if (e instanceof PuxaError) throw e;
    if (e.code === 'ENOENT') throw new PuxaError('missing', String(e));
    if (['EACCES', 'EPERM', 'EROFS'].includes(e.code)) throw new PuxaError('readonly', String(e));
    if (e.code === 'ENOSPC') throw new PuxaError('disk', String(e));
    throw new PuxaError('convert', e.stderr?.toString().trim() || e.message);
  } finally {
    await fs.promises.rm(temp, { force: true });
  }
}

module.exports = { describe, convert, placeOutput, steadyRate };
