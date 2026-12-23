const $ = (sel, root = document) => root.querySelector(sel);
const jobs = new Map();
let lang = 'pt';
let folder = '';
let noteTimer;
let arriving = 0;
let offline = false;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const t = (key) => TEXT[lang][key];

function note(text, sticky) {
  clearTimeout(noteTimer);
  $('#note').textContent = text;
  $('#note').hidden = !text;
  if (text && !sticky) noteTimer = setTimeout(() => note(''), 6000);
}

const clock = (s) => {
  s = Math.round(s);
  const parts = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
  if (!parts[0]) parts.shift();
  return parts.map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':');
};
const bytes = (n) => {
  const unit = n >= 1e9 ? [1e9, 'GB'] : n >= 1e6 ? [1e6, 'MB'] : [1e3, 'KB'];
  return `${(n / unit[0]).toLocaleString(lang, { maximumFractionDigits: 1 })} ${unit[1]}`;
};
const choiceName = (job, c) => {
  if (job.type === 'convert') return c.toUpperCase();
  if (c === 'best') return t('best');
  return /^\d/.test(c) ? `${t('upTo')} ${c}p` : `${t('audio')} ${c.toUpperCase()}`;
};

function metaText(job) {
  if (job.error) return t('e')[job.error] || t('e').unknown;
  if (job.state === 'done') return `${t('saved')} ${job.outputName}`;
  if (job.state === 'working' && job.speed) return `${bytes(job.speed)}/s${job.eta ? `, ${t('left')} ${clock(job.eta)}` : ''}`;
  if (job.type === 'convert') return `${job.ext.toUpperCase()}, ${bytes(job.size)}`;
  return [job.source, job.duration && clock(job.duration)].filter(Boolean).join(', ');
}

function tabText(job) {
  if (job.state === 'working') return job.progress ? `${Math.floor(job.progress * 100)}%` : t('preparing');
  if (job.state === 'reading' || job.state === 'queued') return t(job.state);
  if (job.state === 'done') return t('reveal');
  if (job.state === 'error') return t('retry');
  return t(job.type);
}

function makeRow(id) {
  const row = $('#row').content.firstElementChild.cloneNode(true);
  row.dataset.id = id;
  $('.x', row).onclick = () => window.puxa.remove(id);
  $('.stop', row).onclick = () => window.puxa.cancel(id);
  $('.tab', row).onclick = () => {
    if (jobs.get(id).state === 'done') window.puxa.reveal(id);
    else window.puxa.start(id, $('select', row).value);
  };
  // Picking another format after finishing offers the action again.
  $('select', row).onchange = (e) => { Object.assign(jobs.get(id), { choice: e.target.value, state: 'ready', error: '', progress: 0 }); render(jobs.get(id)); };
  $('.pic img', row).onerror = (e) => { e.target.hidden = true; $('.pic span', row).hidden = false; };
  // Items that arrive together, like a playlist, unroll one after another.
  row.style.setProperty('--delay', `${Math.min(arriving, 10) * 60}ms`);
  if (!arriving) setTimeout(() => { arriving = 0; }, 150);
  arriving += 1;
  $('#list').append(row);
  return row;
}

// Resolves when the tape has reached the end of its lane.
async function whenPulled(row) {
  const tape = $('.tape', row);
  await new Promise(requestAnimationFrame);
  const moves = tape.getAnimations().filter((a) => a.transitionProperty === 'width');
  await Promise.allSettled(moves.map((a) => a.finished));
}

// Paper scraps from the end of the tape.
function celebrate(row) {
  if (calm.matches || document.hidden || row.dataset.state !== 'done') return;
  const box = $('.tab', row).getBoundingClientRect();
  const colors = ['#ffc928', '#2146d0', '#a9dfc9', '#ffe394'];
  for (let i = 0; i < 14; i += 1) {
    const bit = document.createElement('i');
    bit.className = 'scrap';
    bit.style.cssText = `left:${box.right - 20}px;top:${box.top + 14}px;background:${colors[i % colors.length]}`;
    document.body.append(bit);
    const x = -130 + Math.random() * 150;
    const up = -30 - Math.random() * 60;
    const turn = Math.random() * 720 - 360;
    bit.animate([
      { transform: 'none', easing: 'cubic-bezier(.1,.8,.4,1)' },
      { transform: `translate(${x * 0.7}px, ${up}px) rotate(${turn / 2}deg)`, offset: 0.35, easing: 'cubic-bezier(.5,0,.9,.6)' },
      { transform: `translate(${x}px, ${up + 130}px) rotate(${turn}deg)`, opacity: 0 },
    ], { duration: 900 + Math.random() * 400 }).onfinish = () => bit.remove();
  }
}

function rollAway(row) {
  if (!row) return;
  row.removeAttribute('data-id');
  row.inert = true;
  if (calm.matches || document.hidden) { row.remove(); return; }
  const height = row.offsetHeight;
  row.style.overflow = 'hidden';
  row.animate([
    { clipPath: 'inset(0 0 0 0)', height: `${height}px`, marginBottom: '0px', easing: 'cubic-bezier(.6,0,.8,.3)' },
    { clipPath: 'inset(0 100% 0 0)', height: `${height}px`, marginBottom: '0px', offset: 0.6, easing: 'ease-out' },
    { clipPath: 'inset(0 100% 0 0)', height: '0px', paddingBlock: '0px', marginBottom: '-10px' },
  ], { duration: 420 }).onfinish = () => row.remove();
}

// The tape is as long as its tab plus the progress. Hidden rows have no width to measure yet.
function measure(row) {
  const width = $('.tab', row).offsetWidth;
  if (width) $('.lane', row).style.setProperty('--tab', `${width}px`);
}

function render(job) {
  const row = $(`li[data-id="${job.id}"]`) || makeRow(job.id);
  const running = ['queued', 'working'].includes(job.state);
  const before = row.dataset.state;
  row.dataset.state = job.state;
  row.className = `${job.state}${job.state === 'error' ? ' bad' : ''}${job.state === 'working' && !job.progress ? ' preparing' : ''}`;
  if (job.state === 'done' && before === 'working') whenPulled(row).then(() => celebrate(row));
  $('.title', row).textContent = job.title || job.url;
  $('.title', row).title = job.title || job.url;
  $('.meta', row).textContent = metaText(job);
  $('.meta', row).title = job.detail || '';

  const img = $('.pic img', row);
  if (job.thumb && img.getAttribute('src') !== job.thumb) { img.src = job.thumb; img.hidden = false; $('.pic span', row).hidden = true; }
  $('.pic span', row).textContent = job.ext ? job.ext.toUpperCase() : '';

  const select = $('select', row);
  const key = `${lang}:${job.choices}`;
  if (select.dataset.key !== key) {
    select.replaceChildren(...job.choices.map((c) => new Option(choiceName(job, c), c)));
    select.dataset.key = key;
  }
  select.value = job.choice;
  select.hidden = !job.title;
  select.disabled = running;
  select.setAttribute('aria-label', t('format'));

  const tab = $('.tab', row);
  tab.textContent = tabText(job);
  tab.disabled = running || job.state === 'reading';
  measure(row);
  $('.lane', row).style.setProperty('--p', job.progress);
  const stop = $('.stop', row);
  stop.textContent = t('stop');
  stop.hidden = !running;
  // The stop button sits on the free end of the lane, opposite the tab.
  stop.style.left = job.progress > 0.4 ? '8px' : 'auto';
  stop.style.right = job.progress > 0.4 ? 'auto' : '14px';
  const x = $('.x', row);
  x.setAttribute('aria-label', `${t('remove')} ${job.title || job.url}`);
  x.title = t('remove');
  summary();
}

let empty = true;
function setEmpty(value) {
  if (value === empty) return;
  empty = value;
  const apply = () => {
    document.body.classList.toggle('empty', empty);
    document.querySelectorAll('li[data-id]').forEach(measure);
  };
  if (document.startViewTransition && !calm.matches && !document.hidden) document.startViewTransition(apply);
  else apply();
}

function summary() {
  const list = [...jobs.values()];
  setEmpty(!list.length);
  $('#count').textContent = `${list.length} ${t(list.length === 1 ? 'item' : 'items')}`;
  $('#clear').hidden = !list.some((j) => j.state === 'done');
  $('#all').hidden = list.filter((j) => j.state === 'ready').length < 2;
}

function translate() {
  document.documentElement.lang = lang === 'pt' ? 'pt-BR' : 'en';
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  $('#link').placeholder = t('placeholder');
  $('#link').setAttribute('aria-label', t('placeholder'));
  $('#lang').textContent = lang === 'pt' ? 'English' : 'Português';
  $('#folder').textContent = folder;
  $('#folder').title = t('changeFolder');
  jobs.forEach(render);
  summary();
}

async function addText(text) {
  const found = await window.puxa.addText(text);
  if (!found) note(t('noLink'));
  return found;
}
const reportSkipped = (n) => { if (n) note(`${t('skipped')} ${n}`); };

$('#form').onsubmit = async (e) => {
  e.preventDefault();
  if (await addText($('#link').value)) $('#link').value = '';
};
$('#pick').onclick = async () => reportSkipped(await window.puxa.pickFiles());
$('#folder').onclick = async () => { folder = await window.puxa.pickFolder(); translate(); };
$('#lang').onclick = () => { lang = lang === 'pt' ? 'en' : 'pt'; window.puxa.setLang(lang); translate(); };
$('#clear').onclick = () => { for (const j of jobs.values()) if (j.state === 'done') window.puxa.remove(j.id); };
$('#all').onclick = () => { for (const j of jobs.values()) if (j.state === 'ready') window.puxa.start(j.id, j.choice); };

document.addEventListener('paste', (e) => {
  const files = [...e.clipboardData.files];
  const text = e.clipboardData.getData('text');
  if (!text && files.length) { e.preventDefault(); window.puxa.addFiles(files).then(reportSkipped); return; }
  if (e.target === $('#link') && !/https?:\/\//i.test(text)) return;
  e.preventDefault();
  addText(text);
});

let depth = 0;
const dragging = (on) => { if (!on) depth = 0; document.body.classList.toggle('dragging', on); };
document.addEventListener('dragenter', (e) => { e.preventDefault(); depth += 1; dragging(true); });
document.addEventListener('dragleave', () => { depth -= 1; if (depth <= 0) dragging(false); });
document.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragging(false);
  // Read everything before awaiting: the browser empties dataTransfer afterwards.
  const files = [...e.dataTransfer.files];
  const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
  if (/https?:\/\//i.test(text)) await addText(text);
  else if (files.length) reportSkipped(await window.puxa.addFiles(files));
  else note(t('noLink'));
});

window.puxa.on('job', (job) => { jobs.set(job.id, job); render(job); });
window.puxa.on('removed', (id) => { jobs.delete(id); rollAway($(`li[data-id="${id}"]`)); summary(); });
window.puxa.on('offline', (off) => { if (off !== offline) { offline = off; note(off ? t('offline') : '', off); } });
window.puxa.on('tool', (s) => note(s ? `${t('getting')} ${s.tool}, ${Math.floor(s.progress * 100)}%` : '', true));

window.puxa.state().then((s) => { ({ lang } = s); folder = s.outDir; translate(); $('#link').focus(); });
