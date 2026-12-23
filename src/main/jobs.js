const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const dl = require('./download');
const cv = require('./convert');
const { PuxaError } = require('./tools');

const LIMIT = { download: 2, convert: 1, inspect: 3 };

// Seconds from the window. Anything else means the whole video.
function cleanRange(range) {
  const time = (n) => (Number.isFinite(n) && n > 0 ? n : 0);
  const [from, to] = [time(range?.from), time(range?.to)];
  return to && to <= from ? null : { from, to };
}

class Jobs {
  // getConvertDir: where converted files go. Without it they stay next to the original.
  constructor({ tools, tempDir, getOutDir, getConvertDir = () => undefined, onRemove = () => {}, emit }) {
    Object.assign(this, { tools, tempDir, getOutDir, getConvertDir, onRemove, emit });
    this.jobs = new Map();
    this.active = { download: 0, convert: 0, inspect: 0 };
    this.waiting = [];
  }

  view(job) {
    const { abort, file, output, ...rest } = job;
    return { ...rest, outputName: output ? path.basename(output) : '' };
  }

  add(fields) {
    const job = { id: crypto.randomUUID(), state: 'ready', progress: 0, speed: 0, eta: 0, error: '', detail: '', ...fields };
    this.jobs.set(job.id, job);
    this.emit('job', this.view(job));
    return job;
  }

  set(job, fields) {
    Object.assign(job, fields);
    if (this.jobs.has(job.id)) this.emit('job', this.view(job));
  }

  // Runs work when a slot of its type is free.
  enqueue(lane, job, work) {
    job.abort = new AbortController();
    this.waiting.push({ lane, job, work });
    this.pump();
  }

  pump() {
    for (const entry of [...this.waiting]) {
      const { lane, job, work } = entry;
      if (this.active[lane] >= LIMIT[lane]) continue;
      this.waiting.splice(this.waiting.indexOf(entry), 1);
      if (job.abort.signal.aborted) continue;
      this.active[lane] += 1;
      work(job.abort.signal)
        .catch((e) => {
          if (e.code === 'canceled') this.set(job, { state: job.title ? 'ready' : 'error', error: 'canceled', progress: 0 });
          else this.set(job, { state: 'error', progress: 0, error: e instanceof PuxaError ? e.code : 'unknown', detail: e.detail || String(e.message || e) });
        })
        .finally(() => { this.active[lane] -= 1; this.pump(); });
    }
  }

  addText(text) {
    const urls = dl.extractUrls(text);
    for (const url of urls) {
      const job = this.add({ type: 'download', state: 'reading', url, title: '', choices: dl.CHOICES, choice: 'best' });
      this.read(job);
    }
    return urls.length;
  }

  read(job) {
    this.set(job, { state: 'reading', error: '', detail: '' });
    this.enqueue('inspect', job, async (signal) => {
      const [first, ...rest] = await dl.inspect(await this.tools.ytdlp(), job.url, signal);
      this.set(job, { ...first, state: 'ready' });
      for (const item of rest) this.add({ type: 'download', ...item, choices: dl.CHOICES, choice: 'best' });
    });
  }

  addFiles(files) {
    let skipped = 0;
    for (const file of files) {
      const about = cv.describe(file);
      if (!about || !path.isAbsolute(file) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) { skipped += 1; continue; }
      this.add({
        type: 'convert', file, title: path.basename(file), kind: about.kind, ext: about.ext,
        size: fs.statSync(file).size, choices: about.targets, choice: about.targets[0],
      });
    }
    return skipped;
  }

  start(id, choice, wanted) {
    const job = this.jobs.get(id);
    if (!job || !['ready', 'error', 'done'].includes(job.state)) return;
    if (!job.title) return this.read(job);
    if (job.choices.includes(choice)) job.choice = choice;
    const range = cleanRange(wanted);
    if (!range || (job.duration && range.from >= job.duration)) { this.set(job, { state: 'error', progress: 0, error: 'range', detail: '' }); return; }
    this.set(job, { ...range, state: 'queued', progress: 0, speed: 0, eta: 0, error: '', detail: '' });
    const tempDir = path.join(this.tempDir, job.id.slice(0, 8));
    const onProgress = (p) => this.set(job, p);
    this.enqueue(job.type, job, async (signal) => {
      this.set(job, { state: 'working' });
      try {
        const output = job.type === 'download'
          ? await dl.download(await this.tools.ytdlp(), {
            url: job.url, choice: job.choice, range, outDir: this.getOutDir(), tempDir, ffmpegDir: await this.tools.ffmpeg(),
          }, signal, onProgress)
          : await cv.convert({ file: job.file, target: job.choice, range, outDir: this.getConvertDir(), tempDir, getFfmpeg: () => this.tools.ffmpeg() }, signal, onProgress);
        this.set(job, { state: 'done', progress: 1, output });
      } finally {
        await fs.promises.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
      }
    });
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return;
    job.abort?.abort();
    if (job.state === 'queued') this.set(job, { state: 'ready', error: 'canceled' });
  }

  remove(id) {
    const job = this.jobs.get(id);
    if (!job) return;
    this.jobs.delete(id);
    job.abort?.abort();
    this.emit('removed', id);
    this.onRemove(job);
  }

  list() { return [...this.jobs.values()].map((j) => this.view(j)); }
  stopAll() { for (const job of this.jobs.values()) job.abort?.abort(); }
  busy() { return [...this.jobs.values()].some((j) => ['queued', 'working'].includes(j.state)); }
  output(id) { return this.jobs.get(id)?.output; }
}

module.exports = { Jobs, cleanRange };
