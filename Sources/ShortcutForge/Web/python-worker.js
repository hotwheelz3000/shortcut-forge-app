// Runs Python (Pyodide) and unqforge off the page's own thread, so code stuck in a
// loop can't freeze the app. app.js stops a run by ending this worker.
import { loadPyodide } from './pyodide/pyodide.mjs';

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

const reason = (e) => String((e && e.message) || e);

const starting = (async () => {
  const p = await loadPyodide({ indexURL: new URL('pyodide/', self.location.href).href });
  const zip = await (await fetch(new URL('unqforge.zip', self.location.href))).arrayBuffer();
  p.FS.mkdirTree('/uf');
  p.unpackArchive(zip, 'zip', { extractDir: '/uf' });
  p.runPython(PY);
  // topython.py changes the working folder when it's first imported.
  p.runPython('import os; sys.argv = ["x"]; import topython; os.chdir("/tmp")');
  return p;
})();

starting.then(() => postMessage({ ready: true }), (e) => postMessage({ failed: reason(e) }));

self.onmessage = async ({ data }) => {
  try {
    const p = await starting;
    const fn = p.globals.get(data.name);
    try {
      postMessage({ result: JSON.parse(fn(data.arg)) });
    } finally {
      fn.destroy();
    }
  } catch (e) {
    postMessage({ result: { error: reason(e) } });
  }
};
