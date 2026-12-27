// The builder page. Python and unqforge run on the phone, in python-worker.js. The
// app around it (WebViewController.swift) does what a page can't: paste, share and
// keep files, call the signing service and read iCloud links.
import { marked } from './marked.esm.js';

const $ = (sel) => document.querySelector(sel);
const native = (op, args = {}) => window.webkit.messageHandlers.app.postMessage({ op, ...args });

const SAMPLE = `from unqforge import *

s = SC()

s.setvar("total", 0)
with s.repeat(5) as i:
    s.setvar("total", s.calc(E(var("total")) + E(i.index)))

with s.if_(var("total"), ">", 10) as br:
    s.show("big: ", var("total"))
    br.otherwise()
    s.show("small: ", var("total"))
`;

// ---- Editor: a see-through textarea over a colored copy of its text.

const area = $('#editor textarea');
const colored = $('#editor pre');
const gutter = $('#editor .gutter');

const escapeHTML = (t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const TOKENS = new RegExp([
  String.raw`(?<c>#[^\n]*)`,
  String.raw`(?<s>\b[rRbBfFuU]{0,2}(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$))|\b[rRbBfFuU]{0,2}(?:"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)`,
  String.raw`(?<k>\b(?:False|None|True|and|as|assert|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield)\b)`,
  String.raw`(?<t>\b(?:SC|E|var|ts|att)\b(?=\())`,
  String.raw`(?<f>(?<=\.)[A-Za-z_]\w*(?=\())`,
  String.raw`(?<n>\b\d[\w.]*)`,
  String.raw`(?<w>[A-Za-z_]\w*)`,
].join('|'), 'g');

function highlight(code) {
  let out = '';
  let at = 0;
  for (const m of code.matchAll(TOKENS)) {
    const kind = Object.keys(m.groups).find((k) => m.groups[k] !== undefined);
    out += escapeHTML(code.slice(at, m.index));
    out += kind === 'w' ? escapeHTML(m[0]) : `<span class="${kind}">${escapeHTML(m[0])}</span>`;
    at = m.index + m[0].length;
  }
  return out + escapeHTML(code.slice(at));
}

function render() {
  colored.innerHTML = highlight(area.value) + '\n';
  const lines = area.value.split('\n').length;
  gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join('\n');
}

const cleaned = (text) => text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');

// What's open: the code, its name, and its entry in Saved (null until it's built).
let openId = null;
const current = () => ({ code: area.value, name: $('#name').value, id: openId });

const NO_NAME = 'My Shortcut';

function fitName() {
  $('.namefit span').textContent = $('#name').value;
}

function put({ code, name, id }) {
  area.value = code;
  $('#name').value = name;
  fitName();
  openId = id;
  $('#editor').scrollTo(0, 0);
  edited();
}

// Paste, Decompile and Saved replace everything, so they keep what was there.
// Undo swaps the two, so a second tap goes forward again.
let other = null;

function replaceWith(next) {
  const before = current();
  if (before.code === next.code && next.id === null) { return; }
  other = before;
  put(next);
  const undo = $('#undo');
  undo.textContent = 'Undo';
  undo.hidden = false;
}

$('#undo').addEventListener('click', () => {
  const next = other;
  other = current();
  put(next);
  const undo = $('#undo');
  const undone = undo.textContent === 'Undo';
  undo.textContent = undone ? 'Redo' : 'Undo';
  say($('#msg'), undone ? 'back to what you had before.' : 'put back.');
});

function edited() {
  render();
  // The last build no longer matches the code.
  built = null;
  $('#after').hidden = true;
  keepDraft();
}

area.addEventListener('input', edited);
area.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    document.execCommand('insertText', false, '    ');
  } else if (e.key === 'Enter' && !e.isComposing) {
    const line = area.value.slice(0, area.selectionStart).split('\n').pop();
    const indent = line.match(/^ */)[0] + (/:\s*$/.test(line) ? '    ' : '');
    if (indent) {
      e.preventDefault();
      document.execCommand('insertText', false, '\n' + indent);
    }
  }
});

// ---- Python


let built = null;

function status(text, kind = '') {
  $('#status').className = kind;
  $('#status span').textContent = text;
}

function say(el, text, kind = '') {
  el.className = `msg ${kind}`;
  el.textContent = text;
}

const reason = (e) => String((e && e.message) || e);
const plural = (n) => `${n} action${n === 1 ? '' : 's'}`;

let worker = null;
let ready = false;
let running = null; // the answer the page is waiting for: { done, fail }

function start() {
  ready = false;
  status('loading', 'busy');
  const w = new Worker('python-worker.js', { type: 'module' });
  worker = w;
  const failed = (why) => {
    status('failed', 'bad');
    say($('#msg'), `Python didn't start: ${why}`, 'bad');
  };
  w.onmessage = ({ data }) => {
    if (w !== worker) { return; }
    if (data.ready) {
      ready = true;
      status('ready');
      $('#do-build').disabled = false;
      $('#do-decompile').disabled = false;
    } else if (data.failed) {
      failed(data.failed);
    } else if (running) {
      running.done(data.result);
    }
  };
  w.onerror = (e) => {
    if (w !== worker) { return; }
    const why = e.message || 'unknown error';
    if (running) { running.fail(new Error(why)); } else if (!ready) { failed(why); }
  };
}

// Runs a Python function. Its button turns into Stop if that takes a moment.
async function call(button, name, arg) {
  const label = button.textContent;
  const slow = setTimeout(() => { button.textContent = 'Stop'; button.disabled = false; }, 400);
  button.disabled = true;
  try {
    return await new Promise((done, fail) => {
      running = { done, fail };
      worker.postMessage({ name, arg });
    });
  } finally {
    clearTimeout(slow);
    running = null;
    button.textContent = label;
    button.disabled = !ready;
  }
}

// Python can't be interrupted from outside, so end it and start a fresh one.
function stop() {
  worker.terminate();
  const { fail } = running;
  start();
  $('#do-build').disabled = true;
  $('#do-decompile').disabled = true;
  fail(new Error('stopped. Python is restarting.'));
}

const ask = (button, action) => button.addEventListener('click', () => {
  if (running) {
    if (button.textContent === 'Stop') { stop(); }
  } else {
    action();
  }
});

// ---- Build tab

const fileName = () => $('#name').value.trim().replace(/[\/\\:*?"<>|\n]/g, ' ').trim() || NO_NAME;

async function build() {
  area.blur();
  built = null;
  $('#after').hidden = true;
  status('building', 'busy');
  say($('#msg'), 'building...');
  const made = current();
  let r;
  try {
    r = await call($('#do-build'), 'forge_build', made.code);
    status('ready');
  } catch (e) {
    r = { error: reason(e) };
  }
  if (r.error) {
    say($('#msg'), r.error, 'bad');
    return;
  }
  keepBuild(made, r.actions);
  // Edited or replaced while it was building: that result is out of date.
  if (area.value !== made.code) {
    say($('#msg'), 'the code changed while it was building. Tap Build again.');
    return;
  }
  built = r.plist;
  say($('#msg'), `${r.out ? r.out.trimEnd() + '\n' : ''}built ${plural(r.actions)}, all checked`, 'ok');
  $('#after').hidden = false;
  $('#after').scrollIntoView({ block: 'center', behavior: 'smooth' });
}

async function sign() {
  const button = $('#get-shortcut');
  button.disabled = true;
  status('signing', 'busy');
  say($('#msg'), 'signing...');
  try {
    await native('sign', { name: fileName(), data: built });
    say($('#msg'), 'signed. Pick Shortcuts in the share sheet to add it.', 'ok');
  } catch (e) {
    say($('#msg'), `signing failed: ${reason(e)}`, 'bad');
  }
  button.disabled = false;
  status('ready');
}

ask($('#do-build'), build);
$('#get-shortcut').addEventListener('click', sign);
$('#get-plist').addEventListener('click', () => native('share', { name: `${fileName()}.plist`, data: built }));
$('#name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.target.blur(); } });
// The pencil selects the old name, so typing replaces it.
$('#rename').addEventListener('click', () => {
  const name = $('#name');
  name.focus();
  name.setSelectionRange(0, name.value.length);
});
$('#name').addEventListener('blur', () => {
  if (!$('#name').value.trim()) {
    $('#name').value = NO_NAME;
    $('#name').dispatchEvent(new Event('input'));
  }
});

// ---- Decompile tab

async function decompile(getData) {
  const msg = $('#dmsg');
  const button = $('#do-decompile');
  button.disabled = true;
  status('reading', 'busy');
  say(msg, 'reading...');
  try {
    const { data, name } = await getData();
    const r = await call(button, 'forge_decompile', data);
    if (r.error) { throw new Error(r.error); }
    replaceWith({ code: r.code, name: name || NO_NAME, id: null });
    say(msg, 'Turns a shortcut back into Python you can edit and rebuild.');
    say($('#msg'), `decompiled ${plural(r.actions)}. Edit the code, then Build.`, 'ok');
    show('build');
  } catch (e) {
    say(msg, reason(e), 'bad');
  }
  button.disabled = !ready;
  if (ready) { status('ready'); }
}

ask($('#do-decompile'), () => {
  $('#link').blur();
  decompile(() => native('icloud', { link: $('#link').value }));
});
$('#pick').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file || !ready || running) { return; }
  await decompile(async () => {
    const url = await new Promise((done, fail) => {
      const reader = new FileReader();
      reader.onload = () => done(reader.result);
      reader.onerror = () => fail(new Error("couldn't open that file"));
      reader.readAsDataURL(file);
    });
    return { data: url.split(',')[1] || '', name: file.name.replace(/\.[^.]+$/, '') };
  });
  e.target.value = '';
});

// ---- Kept on the phone: the open code (draft) and the Saved list.

let saved = [];
let draftTimer = null;
let loaded = false;
let listLocked = false;

const write = (name, value) => native('write', { name, text: JSON.stringify(value) })
  .catch((e) => say($('#msg'), `couldn't save on this phone: ${reason(e)}`, 'bad'));

function writeDraft() {
  clearTimeout(draftTimer);
  draftTimer = null;
  write('draft', current());
}

function keepDraft() {
  if (!loaded) { return; }
  clearTimeout(draftTimer);
  draftTimer = setTimeout(writeDraft, 400);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && draftTimer) { writeDraft(); }
});

function keepBuild({ code, name, id }, actions) {
  if (listLocked) { return; }
  const entry = saved.find((s) => s.id === id) || saved.find((s) => s.code === code && s.name === name);
  const next = { id: entry ? entry.id : crypto.randomUUID(), code, name, actions, date: Date.now() };
  saved = [next, ...saved.filter((s) => s !== entry)];
  if (area.value === code) { openId = next.id; }
  write('saved', saved);
  writeDraft();
  listSaved();
}

function listSaved() {
  const list = $('#list');
  list.textContent = '';
  $('#none').hidden = saved.length > 0;
  for (const s of saved) {
    const row = $('#row').content.cloneNode(true).firstElementChild;
    const date = new Date(s.date).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    row.querySelector('b').textContent = s.name || NO_NAME;
    row.querySelector('small').textContent = `${plural(s.actions)} · ${date}`;
    const note = s.code.match(/^\s*#\s*(.+)$/m);
    // Decompiled code numbers its actions ("# 0 openurl"); that says nothing here.
    row.querySelector('em').textContent = note && !/^\d+ [\w.]+$/.test(note[1]) ? note[1] : '';
    row.querySelector('.open').addEventListener('click', () => {
      replaceWith({ code: s.code, name: s.name, id: s.id });
      say($('#msg'), 'opened. Tap Build to sign it again.');
      show('build');
    });
    const remove = row.querySelector('.delete');
    remove.setAttribute('aria-label', `Delete ${s.name}`);
    remove.addEventListener('click', () => {
      if (!remove.classList.contains('sure')) {
        remove.classList.add('sure');
        remove.textContent = 'Sure?';
        setTimeout(() => { remove.classList.remove('sure'); remove.textContent = 'Delete'; }, 3000);
        return;
      }
      saved = saved.filter((x) => x !== s);
      if (openId === s.id) { openId = null; }
      write('saved', saved);
      listSaved();
    });
    list.append(row);
  }
}

$('#name').addEventListener('input', () => {
  fitName();
  const entry = saved.find((s) => s.id === openId);
  if (entry) {
    entry.name = $('#name').value;
    listSaved();
    clearTimeout(renameTimer);
    renameTimer = setTimeout(() => write('saved', saved), 400);
  }
  keepDraft();
});
let renameTimer = null;

async function restore() {
  const read = async (name) => {
    const text = await native('read', { name });
    return typeof text === 'string' && text ? JSON.parse(text) : null;
  };
  try {
    const draft = await read('draft');
    if (draft && typeof draft.code === 'string') { put(draft); }
  } catch { /* start with the sample */ }
  try {
    saved = (await read('saved')) || [];
  } catch (e) {
    // Leave the file alone rather than write a new, empty list over it.
    listLocked = true;
    $('#none').textContent = `Couldn't read your saved shortcuts: ${reason(e)}`;
  }
  loaded = true;
  listSaved();
}

// ---- Tabs and pages

let tab = 'build';
const showPaste = () => native('paste', { show: !PAGES[location.hash] && tab !== 'saved' });

function show(name) {
  tab = name;
  for (const t of ['build', 'decompile', 'saved']) {
    $(`#${t}`).hidden = t !== name;
    $(`#tab-${t}`).setAttribute('aria-selected', String(t === name));
  }
  showPaste();
}
$('#tab-build').addEventListener('click', () => show('build'));
$('#tab-decompile').addEventListener('click', () => show('decompile'));
$('#tab-saved').addEventListener('click', () => show('saved'));

const SHOWCASE = `# Showcase

Built with unqforge.

| Shortcut | Actions | What it is |
| --- | --- | --- |
| [ShortSQL](https://routinehub.co/shortcut/26893/) | 4,824 | A SQL database inside Shortcuts: joins, subqueries, transactions |
| UNQ Clipforge | 1,654 | Clipboard history, link cleaning, text tools |
| ShortVM | 788 | A tiny virtual CPU that runs small programs |
| ML Classifier | 574 | Trains a machine-learning classifier on-device |

The original showcase page is offline. This list is from the unqforge README.
`;

const text = async (path) => (await fetch(path)).text();
const PAGES = {
  '#guide': () => text('docs/guide.md'),
  '#actions': () => text('docs/actions.md'),
  '#showcase': async () => SHOWCASE,
  '#license': async () => '# Licenses\n\n' + (await text('docs/licenses.md')),
};
const slug = (t) => t.toLowerCase().trim().replace(/[^\w\- ]/g, '').replace(/ /g, '-');

let homeScroll = 0;

async function route() {
  const page = PAGES[location.hash];
  showPaste();
  if (!page) {
    const wasPage = $('#home').hidden;
    $('#home').hidden = false;
    $('#page').hidden = true;
    if (location.hash === '#ai') {
      $('#ai').scrollIntoView();
    } else if (wasPage) {
      window.scrollTo(0, homeScroll);
    }
    return;
  }
  const want = location.hash;
  const article = $('#page article');
  article.textContent = 'Loading...';
  $('#home').hidden = true;
  $('#page').hidden = false;
  window.scrollTo(0, 0);
  const html = marked.parse(await page());
  if (location.hash !== want) { return; }
  article.innerHTML = html;
  for (const h of article.querySelectorAll('h2, h3, h4')) { h.id = `d-${slug(h.textContent)}`; }
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a) { return; }
  const href = a.getAttribute('href');
  if (!$('#home').hidden) { homeScroll = window.scrollY; }
  if (href === '#ai' && location.hash === '#ai') { $('#ai').scrollIntoView(); }
  if (!a.closest('article')) { return; }
  // Links inside the docs: to each other, or to a heading on the same page.
  if (/^(docs\/)?(guide|actions)\.md/.test(href)) {
    e.preventDefault();
    location.hash = href.includes('actions') ? '#actions' : '#guide';
  } else if (href.startsWith('#')) {
    e.preventDefault();
    const target = document.getElementById(`d-${decodeURIComponent(href.slice(1))}`);
    if (target) { target.scrollIntoView(); }
  } else if (!/^https?:/.test(href)) {
    e.preventDefault();
  }
});
window.addEventListener('hashchange', route);

// ---- Build with AI

$('#copy-prompt').addEventListener('click', async (e) => {
  await native('copy', { text: $('#prompt').textContent });
  e.target.textContent = 'Copied';
  setTimeout(() => { e.target.textContent = 'Copy prompt'; }, 1500);
});
for (const b of document.querySelectorAll('[data-file]')) {
  b.addEventListener('click', () => native('doc', { name: b.dataset.file }));
}

// ---- Called by the app's Paste button. Returns what it did.

window.forgePaste = (value) => {
  if (tab === 'decompile') {
    $('#link').value = value.trim();
    return 'link';
  }
  // Code copied from a chat can bring its ``` fence and odd spaces along.
  const fenced = value.match(/^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/);
  replaceWith({ code: cleaned(fenced ? fenced[1] : value), name: NO_NAME, id: null });
  say($('#msg'), 'pasted. Tap Build to check it, or Undo to go back.');
  return 'code';
};

area.value = SAMPLE;
render();
native('version').then((v) => { $('#version').textContent = v; });
route();
start();
restore();
