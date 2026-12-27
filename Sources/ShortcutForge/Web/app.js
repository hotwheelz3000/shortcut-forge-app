// The builder page. Python (Pyodide) and unqforge run here, on the phone. The app
// around it (WebViewController.swift) does what a page can't: paste, share files,
// call the signing service and read iCloud links.
import { loadPyodide } from './pyodide/pyodide.mjs';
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

function setCode(text) {
  // Non-breaking spaces sneak in when code is copied from a chat or a web page.
  area.value = text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
  $('#editor').scrollTo(0, 0);
  edited();
}

function edited() {
  render();
  // The last build no longer matches the code.
  built = null;
  $('#after').hidden = true;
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

const PY = `
import sys, io, json, base64, contextlib, plistlib, traceback
sys.path[:0] = ["/uf", "/uf/tools"]
import unqforge

def forge_build(code):
    made = []
    real = unqforge.sclib.SC.__init__
    def init(self, *a, **k):
        real(self, *a, **k)
        made.append(self)
    out = io.StringIO()
    unqforge.sclib.SC.__init__ = init
    sys.argv = ["shortcut.py"]
    ns = {"__name__": "__main__"}
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            exec(compile(code, "shortcut.py", "exec"), ns)
        sc = ns.get("s") if ns.get("s") in made else (made[-1] if made else None)
        if sc is None:
            return json.dumps({"error": "no shortcut found: start with s = SC()"})
        if not sc.acts:
            return json.dumps({"error": "the shortcut is empty: add at least one action"})
        data = unqforge.sclib.write_plist(sc.plist(), "/tmp/out.plist")
        return json.dumps({"plist": base64.b64encode(data).decode(), "actions": len(sc.acts), "out": out.getvalue()})
    except SyntaxError as e:
        return json.dumps({"error": "line %s: %s: %s" % (e.lineno, type(e).__name__, e.msg)})
    except BaseException as e:
        lines = [f.lineno for f in traceback.extract_tb(e.__traceback__) if f.filename == "shortcut.py"]
        where = "line %d: " % lines[-1] if lines else ""
        return json.dumps({"error": "%s%s: %s" % (where, type(e).__name__, e)})
    finally:
        unqforge.sclib.SC.__init__ = real

def forge_decompile(b64):
    data = base64.b64decode(b64)
    if data[:4] == b"AEA1":
        return json.dumps({"error": "this .shortcut file is signed, so it can't be read directly. In Shortcuts, share the shortcut as an iCloud link and paste that link here."})
    try:
        pl = plistlib.loads(data)
        acts = pl["WFWorkflowActions"]
    except Exception:
        return json.dumps({"error": "that isn't a shortcut file"})
    try:
        import topython
        code = topython.Gen(acts).run(pl)
        # The app saves the file itself, so drop the script's own ending.
        code = code.rsplit("import sys\\ns.dump(", 1)[0].rstrip() + "\\n"
        return json.dumps({"code": code, "actions": len(acts)})
    except Exception as e:
        return json.dumps({"error": "couldn't decompile it: %s: %s" % (type(e).__name__, e)})
`;

let py = null;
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
// Lets the page show "building" before Python takes over the thread.
const paint = () => new Promise((done) => setTimeout(done, 40));

async function start() {
  status('loading', 'busy');
  try {
    const p = await loadPyodide({ indexURL: new URL('pyodide/', location.href).href });
    const zip = await (await fetch('unqforge.zip')).arrayBuffer();
    p.FS.mkdirTree('/uf');
    p.unpackArchive(zip, 'zip', { extractDir: '/uf' });
    p.runPython(PY);
    // topython.py changes the working folder when it's first imported.
    p.runPython('import os; sys.argv = ["x"]; import topython; os.chdir("/tmp")');
    py = p;
    status('ready');
    $('#do-build').disabled = false;
    $('#do-decompile').disabled = false;
  } catch (e) {
    status('failed', 'bad');
    say($('#msg'), `Python didn't start: ${reason(e)}`, 'bad');
  }
}

function call(name, arg) {
  const fn = py.globals.get(name);
  try {
    return JSON.parse(fn(arg));
  } finally {
    fn.destroy();
  }
}

// ---- Build tab

const fileName = () => $('#name').value.trim().replace(/[\/\\:*?"<>|\n]/g, ' ').trim() || 'My Shortcut';

async function build() {
  area.blur();
  built = null;
  $('#after').hidden = true;
  status('building', 'busy');
  say($('#msg'), 'building...');
  await paint();
  const r = call('forge_build', area.value);
  status('ready');
  if (r.error) {
    say($('#msg'), r.error, 'bad');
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

$('#do-build').addEventListener('click', build);
$('#get-shortcut').addEventListener('click', sign);
$('#get-plist').addEventListener('click', () => native('share', { name: `${fileName()}.plist`, data: built }));
$('#name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.target.blur(); } });

// ---- Decompile tab

async function decompile(getData) {
  const msg = $('#dmsg');
  const button = $('#do-decompile');
  button.disabled = true;
  status('reading', 'busy');
  say(msg, 'reading...');
  try {
    const { data, name } = await getData();
    await paint();
    const r = call('forge_decompile', data);
    if (r.error) { throw new Error(r.error); }
    setCode(r.code);
    if (name) { $('#name').value = name; }
    say(msg, 'Turns a shortcut back into Python you can edit and rebuild.');
    say($('#msg'), `decompiled ${plural(r.actions)}. Edit the code, then Build.`, 'ok');
    show('build');
  } catch (e) {
    say(msg, reason(e), 'bad');
  }
  button.disabled = false;
  status('ready');
}

$('#do-decompile').addEventListener('click', () => {
  $('#link').blur();
  decompile(() => native('icloud', { link: $('#link').value }));
});
$('#pick').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file || !py) { return; }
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

// ---- Tabs and pages

let tab = 'build';

function show(name) {
  tab = name;
  for (const t of ['build', 'decompile']) {
    $(`#${t}`).hidden = t !== name;
    $(`#tab-${t}`).setAttribute('aria-selected', String(t === name));
  }
}
$('#tab-build').addEventListener('click', () => show('build'));
$('#tab-decompile').addEventListener('click', () => show('decompile'));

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
  native('paste', { show: !page });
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
  // Code copied from a chat can bring its ``` fence along.
  const fenced = value.match(/^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/);
  setCode(fenced ? fenced[1] : value);
  say($('#msg'), 'pasted. Tap Build to check it.');
  return 'code';
};

area.value = SAMPLE;
render();
native('version').then((v) => { $('#version').textContent = v; });
route();
start();
