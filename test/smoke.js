// Drives the real app: reads a link, downloads, converts, and takes screenshots into .smoke/.
const { app, BrowserWindow, nativeTheme } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const LINK = process.env.PUXA_LINK || 'https://www.youtube.com/watch?v=aqz-KE-bpKQ'; // Big Buck Bunny, CC BY
const root = path.join(__dirname, '..', '.smoke');
const work = path.join(app.getPath('temp'), 'puxa-smoke'); // short path, outside the project
const out = path.join(work, 'out');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(root, { recursive: true });
fs.rmSync(path.join(work, 'capa.jpg'), { force: true });
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', path.join(work, 'data'));
fs.mkdirSync(path.join(work, 'data'), { recursive: true });
fs.writeFileSync(path.join(work, 'data', 'settings.json'), JSON.stringify({ outDir: out, lang: 'pt' }));
require('../src/main/main.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  let failed = false;
  try {
    while (!BrowserWindow.getAllWindows().length) await wait(100);
    const win = BrowserWindow.getAllWindows()[0];
    const js = (code) => win.webContents.executeJavaScript(code);
    win.webContents.on('console-message', (e) => console.log('console:', e.message));
    const shot = async (name) => { await wait(500); fs.writeFileSync(path.join(root, `${name}.png`), (await win.webContents.capturePage()).toPNG()); };
    const until = async (code, label, ms = 90000) => {
      const end = Date.now() + ms;
      while (!(await js(code))) {
        if (Date.now() > end) throw new Error(`timeout: ${label} ${await js('JSON.stringify([...jobs.values()])')}`);
        await wait(200);
      }
      console.log('ok:', label);
    };
    nativeTheme.themeSource = 'light';
    await wait(1200);
    await js(`folder = 'C:\\\\Users\\\\voce\\\\Downloads'; translate()`);
    await shot('1-empty');
    await js(`addText(${JSON.stringify(LINK)})`);
    await until(`[...jobs.values()].some(j => j.state !== 'reading')`, 'link read');
    console.log(await js(`JSON.stringify([...jobs.values()].map(({title,state,detail,duration}) => ({title,state,detail,duration})))`));
    const png = path.join(work, 'capa.png');
    await sharp({ create: { width: 800, height: 500, channels: 3, background: '#c33' } }).png().toFile(png);
    // A real path has to come from a real drop, so attach one to a file input through the debugger.
    await js(`{ const i = document.createElement('input'); i.type = 'file'; i.id = 'probe'; i.hidden = true; document.body.append(i); }`);
    win.webContents.debugger.attach();
    const { root: doc } = await win.webContents.debugger.sendCommand('DOM.getDocument');
    const { nodeId } = await win.webContents.debugger.sendCommand('DOM.querySelector', { nodeId: doc.nodeId, selector: '#probe' });
    await win.webContents.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files: [png] });
    await js(`{ const d = new DataTransfer(); d.items.add(document.querySelector('#probe').files[0]); document.dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); }`);
    await until(`[...jobs.values()].some(j => j.type === 'convert')`, 'file dropped');
    await shot('2-ready');
    await js(`(() => { const j = [...jobs.values()].find(j => j.type === 'download'); const r = document.querySelector('li[data-id="' + j.id + '"]'); r.querySelector('select').value = '480'; r.querySelector('.tab').click(); })()`);
    await until(`[...jobs.values()].some(j => j.progress > 0.3 || j.state === 'error')`, 'progress');
    await shot('3-working');
    await js(`document.querySelectorAll('li')[1].querySelector('.tab').click()`);
    await until(`[...jobs.values()].every(j => ['done','error'].includes(j.state))`, 'all finished', 150000);
    await js(`addText('https://example.com/nada')`);
    await until(`[...jobs.values()].filter(j => j.state === 'error').length`, 'bad link explained');
    await shot('4-done');
    nativeTheme.themeSource = 'dark';
    win.setSize(620, 640);
    await js(`document.querySelector('#lang').click()`);
    await shot('5-dark-narrow');
    const states = await js(`[...jobs.values()].map(j => [j.type, j.state, j.error, j.detail])`);
    console.log(JSON.stringify(states), fs.readdirSync(out));
    if (states[0][1] !== 'done' || states[1][1] !== 'done') throw new Error('a job failed');
    console.log('SMOKE OK');
  } catch (e) {
    failed = true;
    console.error('SMOKE FAILED', e);
  }
  app.exit(failed ? 1 : 0);
});
