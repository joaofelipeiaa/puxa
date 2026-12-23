const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { PuxaError } = require('./tools');
const run = promisify(execFile);

const KINDS = {
  image: {
    in: ['jpg', 'jpeg', 'jfif', 'png', 'webp', 'avif', 'gif', 'tif', 'tiff', 'svg', 'bmp'],
    out: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'tiff'],
  },
  video: {
    in: ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'wmv', 'flv', 'mpg', 'mpeg', 'ts'],
    out: ['mp4', 'mkv', 'webm', 'mov', 'mp3', 'm4a', 'wav'],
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

const extOf = (file) => path.extname(file).slice(1).toLowerCase();

function describe(file) {
  const ext = extOf(file);
  const kind = Object.keys(KINDS).find((k) => KINDS[k].in.includes(ext));
  if (!kind) return null;
  return { kind, ext, targets: KINDS[kind].out.filter((t) => t !== ext) };
}

// Claims a free name, so an existing file is never overwritten.
async function placeOutput(temp, source, target, outDir) {
  const { dir: sourceDir, name } = path.parse(source);
  const dir = outDir || sourceDir;
  for (let n = 0; ; n += 1) {
    const dest = path.join(dir, `${name}${n ? ` (${n})` : ''}.${target}`);
    try {
      await fs.promises.copyFile(temp, dest, fs.constants.COPYFILE_EXCL);
      return dest;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
}

function videoArgs(target, streams) {
  const codec = (type) => streams.find((s) => s.codec_type === type)?.codec_name;
  if (target === 'webm') {
    return ['-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-row-mt', '1', '-cpu-used', '4', '-pix_fmt', 'yuv420p',
      '-c:a', 'libopus', '-b:a', '160k'];
  }
  const video = codec('video') === 'h264' ? ['-c:v', 'copy']
    : ['-c:v', 'libx264', '-crf', '20', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2'];
  const audio = codec('audio') === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k'];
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
    ({ stdout: input } = await run(path.join(dir, 'ffmpeg.exe'),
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

async function convert({ file, target, outDir, tempDir, getFfmpeg }, signal, onProgress) {
  const about = describe(file);
  if (!about || !about.targets.includes(target)) throw new PuxaError('filetype', extOf(file));
  // Same format under another name: copy the bytes, lose nothing.
  if (JPEG.includes(about.ext) && JPEG.includes(target)) return placeOutput(file, file, target, outDir);

  await fs.promises.mkdir(tempDir, { recursive: true });
  const temp = path.join(tempDir, `${crypto.randomUUID().slice(0, 8)}.${target}`);
  try {
    if (about.kind === 'image') {
      await convertImage(file, target, temp, getFfmpeg);
    } else {
      const dir = await getFfmpeg();
      const { stdout } = await run(path.join(dir, 'ffprobe.exe'),
        ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name', '-of', 'json', file],
        { windowsHide: true });
      const probe = JSON.parse(stdout);
      const streams = probe.streams || [];
      const toAudio = Object.hasOwn(AUDIO_ARGS, target);
      if (toAudio && !streams.some((s) => s.codec_type === 'audio')) throw new PuxaError('noaudio');
      const args = toAudio ? ['-map', '0:a:0', '-vn', ...AUDIO_ARGS[target]]
        : ['-map', '0:v:0', '-map', '0:a:0?', ...videoArgs(target, streams)];
      await ffmpeg(path.join(dir, 'ffmpeg.exe'), ['-y', '-i', file, ...args, temp],
        Number(probe.format?.duration) || 0, signal, onProgress);
    }
    if (signal?.aborted) throw new PuxaError('canceled');
    return await placeOutput(temp, file, target, outDir);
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

module.exports = { describe, convert, videoArgs };
