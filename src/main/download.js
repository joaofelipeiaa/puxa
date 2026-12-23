const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { PuxaError } = require('./tools');
const { convert, placeOutput } = require('./convert');

const MAX_PLAYLIST = 200;
const CHOICES = ['best', '1080', '720', '480', 'edit', 'mp3', 'm4a', 'wav', 'frame', 'thumb', 'srt'];
const AUDIO = ['mp3', 'm4a', 'wav'];

function extractUrls(text) {
  const found = String(text).match(/https?:\/\/[^\s<>"']+/gi) || [];
  return [...new Set(found)].filter((u) => URL.canParse(u));
}

function formatArgs(choice, cut) {
  if (AUDIO.includes(choice)) {
    return ['-f', 'ba/b', '-x', '--audio-format', choice, '--audio-quality', '0',
      ...(choice === 'wav' ? ['--ppa', 'ExtractAudio:-ar 48000'] : [])];
  }
  if (choice === 'frame') return ['-f', 'bv*/b', '-S', 'hdr:sdr'];
  if (choice === 'edit' || (cut && choice === 'best')) {
    return ['-f', 'bv*+ba/b', '-S', 'hdr:sdr', '--merge-output-format', cut ? 'mp4' : 'mkv'];
  }
  if (choice === 'best') return ['-f', 'bv*+ba/b', '--merge-output-format', 'mp4/mkv'];
  if (!CHOICES.includes(choice)) throw new PuxaError('unknown', `format ${choice}`);
  // Resolution first, then the codecs that play everywhere.
  return ['-f', 'bv*+ba/b', '-S', `res:${choice},vcodec:h264,acodec:aac`, '--merge-output-format', 'mp4'];
}

// Cutting between keyframes means encoding again; this keeps the loss invisible.
function cutArgs(choice, { from = 0, to = 0 }) {
  const args = ['--download-sections', `*${from}-${to || 'inf'}`];
  if (AUDIO.includes(choice)) return args;
  const quality = choice === 'frame' ? '-qp 0 -preset ultrafast' : choice === 'edit' ? '-crf 12 -preset veryfast' : '-crf 18 -preset fast';
  return [...args, '--force-keyframes-at-cuts', '--downloader-args',
    `ffmpeg_o:-c:v libx264 ${quality} -pix_fmt yuv420p -c:a aac -b:a 256k`];
}

// 130.5 becomes 2m10.5s, which is safe in a file name.
function stamp(s) {
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
  return `${h ? `${h}h` : ''}${h || m ? `${m}m` : ''}${Number((s % 60).toFixed(2))}s`;
}

// The spoken language first, written by a person if possible.
function pickSubtitle({ language, subtitles, automatic_captions: automatic }) {
  const manual = Object.keys(subtitles || {}).filter((k) => k !== 'live_chat');
  const auto = Object.keys(automatic || {});
  const base = (l) => l.split('-')[0];
  const spoken = language || auto.find((k) => k.endsWith('-orig'))?.replace(/-orig$/, '');
  const written = spoken && (manual.find((k) => k === spoken) || manual.find((k) => base(k) === base(spoken)));
  if (written) return { lang: written, auto: false };
  const heard = spoken && [`${spoken}-orig`, `${base(spoken)}-orig`, spoken, base(spoken)].find((k) => auto.includes(k));
  if (heard) return { lang: heard, auto: true };
  if (manual.length) return { lang: manual[0], auto: false };
  return null;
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

function start(exe, args, signal, onLine, onErr = () => {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new PuxaError('canceled'));
    const child = spawn(exe, args, {
      windowsHide: true,
      detached: process.platform !== 'win32', // its own process group, so it can be stopped as one
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    let stderr = '';
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', onLine);
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr = (stderr + d).slice(-20000); onErr(d); });
    // yt-dlp starts FFmpeg itself, so the whole tree has to stop.
    const stop = () => {
      if (process.platform === 'win32') { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); return; }
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
    };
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
  const twoStreams = ![...AUDIO, 'frame'].includes(choice);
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

async function fetchMedia(exe, { url, choice, range, outDir, tempDir, ffmpegDir }, signal, onProgress) {
  let file = '';
  const cut = range.from || range.to;
  const track = progressTracker(choice, onProgress);
  const length = range.to ? range.to - (range.from || 0) : 0;
  // For a part of a video, yt-dlp hands over to FFmpeg, which reports the time it has reached.
  const trackCut = (text) => {
    const m = length && [...text.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop();
    if (m) onProgress({ progress: Math.min((m[1] * 3600 + m[2] * 60 + Number(m[3])) / length, 0.99) });
  };
  const part = choice === 'frame' ? stamp(range.from) : `${stamp(range.from || 0)}-${range.to ? stamp(range.to) : 'end'}`;
  const suffix = `${/^\d+$/.test(choice) ? ` ${choice}p` : ''}${cut ? ` ${part}` : ''}`;
  await start(exe, [
    ...BASE, ...formatArgs(choice, cut), ...(cut ? cutArgs(choice, range) : []),
    '--newline', '--no-quiet', '--progress',
    '--progress-template', 'download:PUXA|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s',
    '--print', 'after_move:PUXAFILE|%(filepath)s',
    '--windows-filenames', '--no-mtime', '--ffmpeg-location', ffmpegDir,
    '-P', outDir, '-P', `temp:${tempDir}`,
    '-o', `%(title).80B [%(id)s]${suffix}.%(ext)s`,
    '--', url,
  ], signal, (line) => {
    if (line.startsWith('PUXA|')) { if (!cut) track(line); } else if (line.startsWith('PUXAFILE|')) file = path.normalize(line.slice(9));
  }, cut ? trackCut : undefined);
  if (!file) throw new PuxaError('unknown', 'yt-dlp did not report the saved file');
  return file;
}

// Cover image or subtitles, without the video.
async function fetchExtra(exe, { url, choice, outDir, tempDir, ffmpegDir }, signal) {
  const dir = path.join(tempDir, 'x');
  await fs.promises.mkdir(dir, { recursive: true });
  const common = ['--skip-download', '--windows-filenames', '--ffmpeg-location', ffmpegDir, '-P', dir, '-o', '%(title).80B [%(id)s].%(ext)s'];
  if (choice === 'thumb') {
    await start(exe, [...BASE, ...common, '--write-thumbnail', '--convert-thumbnails', 'jpg', '--', url], signal, () => {});
  } else {
    let out = '';
    await start(exe, [...BASE, '-J', '--', url], signal, (l) => { out += l; });
    const sub = pickSubtitle(JSON.parse(out));
    if (!sub) throw new PuxaError('nosubs');
    const info = path.join(tempDir, 'info.json');
    await fs.promises.writeFile(info, out);
    await start(exe, [...BASE, ...common, sub.auto ? '--write-auto-subs' : '--write-subs', '--sub-langs', sub.lang,
      '--sub-format', 'srt/vtt/best', '--convert-subs', 'srt', '--load-info-json', info], signal, () => {});
  }
  const ext = choice === 'thumb' ? 'jpg' : 'srt';
  const name = (await fs.promises.readdir(dir)).find((f) => f.endsWith(`.${ext}`));
  if (!name) throw new PuxaError(choice === 'thumb' ? 'nothumb' : 'nosubs');
  return placeOutput(path.join(dir, name), path.join(dir, name), ext, outDir);
}

async function download(exe, job, signal, report) {
  let shown = 0;
  const onProgress = (p) => { shown = Math.max(shown, p.progress); report({ ...p, progress: shown }); };
  const { choice, outDir, tempDir, ffmpegDir } = job;
  if (choice === 'thumb' || choice === 'srt') return fetchExtra(exe, job, signal);
  if (choice !== 'edit' && choice !== 'frame') return fetchMedia(exe, job, signal, onProgress);
  // These need a second step, so the download is only an intermediate file.
  const from = job.range.from || 0;
  const range = choice === 'frame' ? { from, to: from + 1 } : job.range;
  const file = await fetchMedia(exe, { ...job, range, outDir: path.join(tempDir, 'dl') }, signal,
    (p) => onProgress({ ...p, progress: p.progress * 0.6 }));
  onProgress({ progress: 0.6, speed: 0, eta: 0 });
  return convert({ file, target: choice, outDir, tempDir, getFfmpeg: async () => ffmpegDir }, signal,
    (p) => onProgress({ progress: 0.6 + p.progress * 0.39 }));
}

module.exports = { CHOICES, extractUrls, formatArgs, cutArgs, stamp, pickSubtitle, errorFrom, progressTracker, inspect, download };
