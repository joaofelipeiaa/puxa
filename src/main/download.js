const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { PuxaError } = require('./tools');

const MAX_PLAYLIST = 200;
const CHOICES = ['best', '1080', '720', '480', 'mp3', 'm4a'];

function extractUrls(text) {
  const found = String(text).match(/https?:\/\/[^\s<>"']+/gi) || [];
  return [...new Set(found)].filter((u) => URL.canParse(u));
}

function formatArgs(choice) {
  if (choice === 'mp3' || choice === 'm4a') {
    return ['-f', 'ba/b', '-x', '--audio-format', choice, '--audio-quality', '0'];
  }
  if (choice === 'best') return ['-f', 'bv*+ba/b', '--merge-output-format', 'mp4/mkv'];
  if (!CHOICES.includes(choice)) throw new PuxaError('unknown', `format ${choice}`);
  // Resolution first, then the codecs that play everywhere.
  return ['-f', 'bv*+ba/b', '-S', `res:${choice},vcodec:h264,acodec:aac`, '--merge-output-format', 'mp4'];
}

function errorFrom(stderr) {
  const lines = stderr.split(/\r?\n/).filter((l) => l.startsWith('ERROR:'));
  const detail = (lines.pop() || stderr.trim().split(/\r?\n/).pop() || '').replace(/^ERROR:\s*/, '');
  const rules = [
    [/unsupported url|no video could be found|no video formats/i, 'unsupported'],
    [/drm/i, 'drm'],
    [/not a bot|429|too many requests/i, 'blocked'],
    [/private|log ?in|sign in|cookies|members-only/i, 'private'],
    [/unavailable|removed|404|does not exist/i, 'unavailable'],
    [/no space left/i, 'disk'],
    [/getaddrinfo|timed out|connection|urlopen|resolve/i, 'network'],
  ];
  const hit = rules.find(([re]) => re.test(detail));
  return new PuxaError(hit ? hit[1] : 'unknown', detail);
}

// Electron can run as plain Node, which gives yt-dlp the JavaScript runtime YouTube needs.
const BASE = ['--ignore-config', '--no-colors', '--encoding', 'utf-8', '--no-playlist',
  '--no-js-runtimes', '--js-runtimes', `node:${process.execPath}`];

function start(exe, args, signal, onLine) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new PuxaError('canceled'));
    const child = spawn(exe, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    let stderr = '';
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', onLine);
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr = (stderr + d).slice(-20000); });
    // yt-dlp starts FFmpeg itself, so the whole tree has to stop.
    const stop = () => spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    signal?.addEventListener('abort', stop, { once: true });
    child.on('error', (e) => reject(new PuxaError('tool', String(e))));
    child.on('close', (code) => {
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) reject(new PuxaError('canceled'));
      else if (code) reject(errorFrom(stderr));
      else resolve();
    });
  });
}

function toItem(info, fallbackUrl) {
  const thumbs = info.thumbnails || [];
  const thumb = info.thumbnail || thumbs[thumbs.length - 1]?.url || '';
  const url = info.webpage_url || info.url || fallbackUrl;
  return {
    url: /^https?:/i.test(url) ? url : fallbackUrl,
    title: info.title || url,
    source: info.uploader || info.channel || info.extractor_key || '',
    duration: info.duration || 0,
    thumb: /^https:/i.test(thumb) ? thumb : '',
  };
}

async function inspect(exe, url, signal) {
  let out = '';
  await start(exe, [...BASE, '--flat-playlist', '--playlist-end', String(MAX_PLAYLIST), '-J', '--', url],
    signal, (l) => { out += l; });
  const info = JSON.parse(out);
  if (info?._type !== 'playlist') return [toItem(info, url)];
  const items = (info.entries || []).filter((e) => e && (e.url || e.webpage_url)).map((e) => toItem(e, e.url));
  if (!items.length) throw new PuxaError('unsupported', 'empty playlist');
  return items;
}

function progressTracker(choice, onProgress) {
  const twoStreams = !['mp3', 'm4a'].includes(choice);
  let stage = 0;
  let last = 0;
  let shown = 0;
  return (line) => {
    const [, got, total, estimate, speed, eta] = line.split('|');
    const size = Number(total) || Number(estimate);
    if (!size) return;
    const part = Math.min(Number(got) / size, 1) || 0;
    if (last > 0.9 && part < 0.5) stage += 1; // video finished, audio began
    last = part;
    const overall = !twoStreams ? part : stage === 0 ? part * 0.9 : 0.9 + part * 0.1;
    shown = Math.max(shown, Math.min(overall, 0.99));
    onProgress({ progress: shown, speed: Number(speed) || 0, eta: Number(eta) || 0 });
  };
}

async function download(exe, { url, choice, outDir, tempDir, ffmpegDir }, signal, onProgress) {
  let file = '';
  const track = progressTracker(choice, onProgress);
  await start(exe, [
    ...BASE, ...formatArgs(choice),
    '--newline', '--no-quiet', '--progress',
    '--progress-template', 'download:PUXA|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s',
    '--print', 'after_move:PUXAFILE|%(filepath)s',
    '--windows-filenames', '--no-mtime', '--ffmpeg-location', ffmpegDir,
    '-P', outDir, '-P', `temp:${tempDir}`,
    '-o', `%(title).80B [%(id)s]${/^\d+$/.test(choice) ? ` ${choice}p` : ''}.%(ext)s`,
    '--', url,
  ], signal, (line) => {
    if (line.startsWith('PUXA|')) track(line);
    else if (line.startsWith('PUXAFILE|')) file = path.normalize(line.slice(9));
  });
  if (!file) throw new PuxaError('unknown', 'yt-dlp did not report the saved file');
  return file;
}

module.exports = { CHOICES, extractUrls, formatArgs, errorFrom, progressTracker, inspect, download };
