// Finds or downloads the two external programs Puxa drives: yt-dlp and FFmpeg.
// Neither ships inside Puxa; both come from their official GitHub releases.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const run = promisify(execFile);

const YTDLP = 'https://github.com/yt-dlp/yt-dlp/releases';
const FFMPEG = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest';
const FFMPEG_ZIP = 'ffmpeg-master-latest-win64-gpl-shared.zip';
const DAY = 24 * 60 * 60 * 1000;

class PuxaError extends Error {
  constructor(code, detail = '') {
    super(detail || code);
    this.code = code;
    this.detail = detail;
  }
}

function parseSums(text, name) {
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m && m[2].trim() === name) return m[1].toLowerCase();
  }
  return null;
}

async function get(url) {
  let res;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new PuxaError('network', String(e.cause || e));
  }
  if (!res.ok) throw new PuxaError('network', `${res.status} ${url}`);
  return res;
}

// Downloads to a temporary name and only moves it into place if the hash matches.
async function downloadVerified(url, sumsUrl, name, dest, onProgress) {
  const expected = parseSums(await (await get(sumsUrl)).text(), name);
  if (!expected) throw new PuxaError('checksum', `no checksum for ${name}`);
  const res = await get(url);
  const total = Number(res.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  const tmp = `${dest}.${process.pid}.part`;
  let got = 0;
  try {
    await pipeline(
      Readable.fromWeb(res.body),
      async function* (source) {
        for await (const chunk of source) {
          hash.update(chunk);
          got += chunk.length;
          onProgress?.(total ? got / total : 0);
          yield chunk;
        }
      },
      fs.createWriteStream(tmp),
    );
    if (hash.digest('hex') !== expected) throw new PuxaError('checksum', name);
    await fs.promises.rename(tmp, dest);
  } catch (e) {
    await fs.promises.rm(tmp, { force: true });
    if (e instanceof PuxaError) throw e;
    throw new PuxaError(e.code === 'ENOSPC' ? 'disk' : 'network', String(e));
  }
}

function findOnPath(exe) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (path.isAbsolute(dir) && fs.existsSync(path.join(dir, exe))) return dir;
  }
  return null;
}

class Tools {
  constructor(dir, onStatus = () => {}) {
    this.dir = dir;
    this.onStatus = onStatus;
    this.pending = {};
    fs.mkdirSync(dir, { recursive: true });
  }

  // Concurrent callers share one attempt; a failed attempt can be retried.
  once(key, fn) {
    this.pending[key] ??= fn()
      .catch((e) => { delete this.pending[key]; throw e; })
      .finally(() => this.onStatus(null));
    return this.pending[key];
  }

  ytdlp() {
    return this.once('ytdlp', async () => {
      const exe = path.join(this.dir, 'yt-dlp.exe');
      const stamp = path.join(this.dir, 'yt-dlp.json');
      const have = fs.existsSync(exe);
      let info = {};
      try { info = JSON.parse(fs.readFileSync(stamp, 'utf8')); } catch { /* first run */ }
      if (have && Date.now() - (info.checked || 0) < DAY) return exe;
      try {
        const latest = await get(`${YTDLP}/latest`);
        const tag = latest.url.split('/').pop();
        await latest.body?.cancel();
        if (!/^[\d.]+$/.test(tag)) throw new PuxaError('network', `unexpected release ${tag}`);
        if (!have || tag !== info.version) {
          const base = `${YTDLP}/download/${tag}`;
          await downloadVerified(`${base}/yt-dlp.exe`, `${base}/SHA2-256SUMS`, 'yt-dlp.exe', exe,
            (p) => this.onStatus({ tool: 'yt-dlp', progress: p }));
        }
        fs.writeFileSync(stamp, JSON.stringify({ version: tag, checked: Date.now() }));
      } catch (e) {
        if (!have) throw e; // an older yt-dlp is better than none
      }
      return exe;
    });
  }

  // Resolves to the folder that holds ffmpeg.exe and ffprobe.exe.
  ffmpeg() {
    return this.once('ffmpeg', async () => {
      const own = path.join(this.dir, 'ffmpeg');
      if (fs.existsSync(path.join(own, 'ffmpeg.exe'))) return own;
      const system = findOnPath('ffmpeg.exe');
      if (system && fs.existsSync(path.join(system, 'ffprobe.exe'))) return system;
      return this.installFfmpeg(FFMPEG);
    });
  }

  async installFfmpeg(base) {
    const own = path.join(this.dir, 'ffmpeg');
    const zip = path.join(this.dir, FFMPEG_ZIP);
    const unpack = path.join(this.dir, 'ffmpeg-unpack');
    await downloadVerified(`${base}/${FFMPEG_ZIP}`, `${base}/checksums.sha256`, FFMPEG_ZIP, zip,
      (p) => this.onStatus({ tool: 'FFmpeg', progress: p }));
    try {
      await fs.promises.rm(unpack, { recursive: true, force: true });
      await fs.promises.mkdir(unpack);
      // Windows 10 and later include bsdtar, which reads zip files.
      const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
      await run(tar, ['-xf', zip, '-C', unpack, '--strip-components=1'], { windowsHide: true });
      await fs.promises.rm(own, { recursive: true, force: true });
      await fs.promises.rename(path.join(unpack, 'bin'), own);
      return own;
    } finally {
      await fs.promises.rm(zip, { force: true });
      await fs.promises.rm(unpack, { recursive: true, force: true });
    }
  }
}

module.exports = { Tools, PuxaError, parseSums, FFMPEG_ZIP };
