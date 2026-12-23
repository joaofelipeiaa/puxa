// In the desktop app, the preload script provides window.puxa. In a browser, this does.
if (!window.puxa) {
  document.documentElement.classList.add('web');
  const listeners = {};
  const known = new Set();
  const tell = (event, data) => listeners[event]?.(data);
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'x-puxa': '1' }, body });
  const call = (name) => async (...args) => (await post(`/api/${name}`, JSON.stringify(args))).json();

  async function addFiles(files) {
    let skipped = 0;
    for (const file of files) {
      const ok = await post(`/upload?name=${encodeURIComponent(file.name)}`, file).then((r) => r.ok, () => false);
      if (!ok) skipped += 1;
    }
    return skipped;
  }

  function pickFiles() {
    return new Promise((resolve) => {
      const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true });
      input.onchange = () => resolve(addFiles([...input.files]));
      input.oncancel = () => resolve(0);
      input.click();
    });
  }

  // Browsers do not reveal folder paths, so ask for one.
  async function pickFolder() {
    const current = (await call('state')()).outDir;
    const box = document.querySelector('#ask-folder');
    const input = document.querySelector('#path');
    const bad = document.querySelector('#path-bad');
    input.value = current;
    bad.hidden = true;
    box.showModal();
    input.select();
    return new Promise((resolve) => {
      let chosen = current;
      box.querySelector('form').onsubmit = async (e) => {
        e.preventDefault();
        const dir = await call('set-folder')(input.value.trim().replace(/^"|"$/g, ''));
        if (dir) { chosen = dir; box.close(); } else bad.hidden = false;
      };
      document.querySelector('#path-cancel').onclick = () => box.close();
      box.onclose = () => resolve(chosen);
    });
  }

  window.puxa = {
    state: call('state'), addText: call('add-text'), setLang: call('set-lang'), start: call('start'),
    cancel: call('cancel'), remove: call('remove'), reveal: call('reveal'),
    addFiles, pickFiles, pickFolder,
    on: (event, fn) => { listeners[event] = fn; },
  };

  // Connect after app.js has registered its listeners.
  window.addEventListener('load', () => {
    const source = new EventSource('/events');
    const on = (event, fn) => source.addEventListener(event, (e) => fn(JSON.parse(e.data)));
    on('snapshot', (list) => {
      const now = new Set(list.map((j) => j.id));
      for (const id of known) if (!now.has(id)) { known.delete(id); tell('removed', id); }
      for (const job of list) { known.add(job.id); tell('job', job); }
      tell('offline', false);
    });
    on('job', (job) => { known.add(job.id); tell('job', job); });
    on('removed', (id) => { known.delete(id); tell('removed', id); });
    on('tool', (s) => tell('tool', s));
    source.onerror = () => tell('offline', true);
  });
}
