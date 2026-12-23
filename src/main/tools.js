// Finds or downloads the two external programs Puxa drives: yt-dlp and FFmpeg.
// Neither ships inside Puxa. See THIRD_PARTY.md for where they come from.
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
const WINDOWS = process.platform === 'win32';
const YTDLP_FILE = {
  win32: 'yt-dlp.exe', darwin: 'yt-dlp_macos', linux: process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux',
}[process.platform];

const bin = (dir, name) => path.join(dir, WINDOWS ? `${name}.exe` : name);

function ffmpegFiles(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') {
    // The builds above do not cover macOS. These are fixed to one version and hash.
    const [folder, ffmpeg, ffprobe] = arch === 'arm64'
      ? ['arm64/1795207104_9.1', '1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1', '6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd']
      : ['amd64/1795212433_9.1', '35b3d82cccc2c1d644d49d15f5e57eb913a08ef68f798042c90eecec62c51f1e', '41ca7b7cba7992e33f1da3f1bf54db8ec103a4d387b1bfac3162062e8b1074ad'];
    const base = `https://ffmpeg.martin-riedl.de/download/macos/${folder}`;
    return [{ url: base, name: 'ffmpeg.zip', sha256: ffmpeg }, { url: base, name: 'ffprobe.zip', sha256: ffprobe }];
  }
  const name = platform === 'win32' ? 'ffmpeg-master-latest-win64-gpl-shared.zip'
    : `ffmpeg-master-latest-linux${arch === 'arm64' ? 'arm64' : '64'}-gpl.tar.xz`;
  return [{ url: FFMPEG, name }];
}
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
async function downloadVerified(url, { sumsUrl, sha256 }, name, dest, onProgress) {
  const expected = sha256 || parseSums(await (await get(sumsUrl)).text(), name);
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

// Some systems ship an FFmpeg without the encoders Puxa needs.
async function isComplete(dir) {
  try {
    const list = async (what) => (await run(bin(dir, 'ffmpeg'), ['-hide_banner', what], { windowsHide: true, maxBuffer: 1 << 24 })).stdout;
    const [encoders, filters] = await Promise.all([list('-encoders'), list('-filters')]);
    return ['libx264', 'libvpx-vp9', 'libmp3lame', 'libopus', 'libvorbis'].every((e) => encoders.includes(` ${e} `))
      && filters.includes(' zscale ');
  } catch {
    return false;
  }
}

async function findFfmpeg() {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  // Apps opened from the Finder do not see the Homebrew folders.
  if (process.platform === 'darwin') dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  const dir = dirs.find((d) => path.isAbsolute(d) && fs.existsSync(bin(d, 'ffmpeg')) && fs.existsSync(bin(d, 'ffprobe')));
  return dir && await isComplete(dir) ? dir : null;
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
      const exe = bin(this.dir, 'yt-dlp');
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
          await downloadVerified(`${base}/${YTDLP_FILE}`, { sumsUrl: `${base}/SHA2-256SUMS` }, YTDLP_FILE, exe,
            (p) => this.onStatus({ tool: 'yt-dlp', progress: p }));
          if (!WINDOWS) await fs.promises.chmod(exe, 0o755);
        }
        fs.writeFileSync(stamp, JSON.stringify({ version: tag, checked: Date.now() }));
      } catch (e) {
        if (!have) throw e; // an older yt-dlp is better than none
      }
      return exe;
    });
  }

  // Resolves to the folder that holds ffmpeg and ffprobe.
  ffmpeg() {
    return this.once('ffmpeg', async () => {
      const own = path.join(this.dir, 'ffmpeg');
      if (fs.existsSync(bin(own, 'ffmpeg'))) return own;
      return await findFfmpeg() || this.installFfmpeg();
    });
  }

  async installFfmpeg(files = ffmpegFiles()) {
    const own = path.join(this.dir, 'ffmpeg');
    const unpack = path.join(this.dir, 'ffmpeg-unpack');
    // Windows 10 and macOS include bsdtar, which reads zip files. On Linux the file is a tar.
    const tar = { win32: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), darwin: '/usr/bin/tar' }[process.platform] || 'tar';
    const archives = files.map((f) => path.join(this.dir, f.name));
    try {
      await fs.promises.rm(unpack, { recursive: true, force: true });
      await fs.promises.mkdir(unpack);
      for (const [i, { url, name, sha256 }] of files.entries()) {
        await downloadVerified(`${url}/${name}`, { sumsUrl: `${url}/checksums.sha256`, sha256 }, name, archives[i],
          (p) => this.onStatus({ tool: 'FFmpeg', progress: (i + p) / files.length }));
        await run(tar, ['-xf', archives[i], '-C', unpack], { windowsHide: true });
      }
      // Some archives hold the programs directly, others hold <version>/bin.
      const [first] = await fs.promises.readdir(unpack);
      const found = [unpack, path.join(unpack, first, 'bin')].find((d) => fs.existsSync(bin(d, 'ffmpeg')) && fs.existsSync(bin(d, 'ffprobe')));
      if (!found) throw new PuxaError('tool', 'ffmpeg missing from the archive');
      await fs.promises.rm(own, { recursive: true, force: true });
      await fs.promises.rename(found, own);
      return own;
    } finally {
      for (const f of archives) await fs.promises.rm(f, { force: true });
      await fs.promises.rm(unpack, { recursive: true, force: true });
    }
  }
}

module.exports = { Tools, PuxaError, parseSums, ffmpegFiles, bin };
