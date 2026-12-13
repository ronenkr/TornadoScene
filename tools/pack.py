#!/usr/bin/env python3
"""Pack the whole project (index.html + src/**/*.js + vendored three.js) into ONE self-contained HTML file.

  python tools/pack.py [--out dist/the-eye.html] [--no-gzip]

No bundler needed: every ES module is embedded (gzip + base64), turned into a Blob URL at start-up and
registered in an import map under a canonical bare specifier ('app/src/core/state.js'); relative import
specifiers are rewritten to those canonical names and every dynamic import() goes through a tiny resolver,
so cyclic imports, dynamic imports with computed specifiers and 'three' all keep working.
The result runs from file:// (double click) or any static host: no network, no external files.
"""
import argparse, base64, gzip, json, os, posixpath, re, sys, time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

VENDOR_THREE = "vendor/three/build/three.module.js"
VENDOR_CORE = "vendor/three/build/three.core.js"
ADDONS_PREFIX = "vendor/three/examples/jsm/"


def canon(path):
    return "app/" + path


def read(path):
    with open(os.path.join(ROOT, path), "r", encoding="utf-8") as f:
        return f.read()


STATIC_FROM = re.compile(r"""(?P<head>\b(?:import|export)\b(?:[^;'"`]|\n)*?\bfrom\s*)(?P<q>['"])(?P<spec>[^'"\n]+)(?P=q)""")
STATIC_SIDE = re.compile(r"""(?P<head>^[ \t]*import\s*)(?P<q>['"])(?P<spec>[^'"\n]+)(?P=q)""", re.M)
DYNAMIC = re.compile(r"""(?<![\w$.])import\s*\(""")


def resolve_spec(spec, importer):
    """Return (canonical specifier, project path or None)."""
    if spec == "three":
        return "three", VENDOR_THREE
    if spec.startswith("three/addons/"):
        p = ADDONS_PREFIX + spec[len("three/addons/"):]
        return canon(p), p
    if spec.startswith("./") or spec.startswith("../"):
        p = posixpath.normpath(posixpath.join(posixpath.dirname(importer), spec))
        return canon(p), p
    return spec, None  # unknown bare specifier / absolute URL: leave alone


def rewrite_module(src, path, deps):
    def sub_static(m):
        c, p = resolve_spec(m.group("spec"), path)
        if p:
            deps.add(p)
        return m.group("head") + m.group("q") + c + m.group("q")

    src = STATIC_FROM.sub(sub_static, src)
    src = STATIC_SIDE.sub(sub_static, src)
    # dynamic imports -> resolver bound to this module (handles literal and computed specifiers at run time)
    n_dyn = len(DYNAMIC.findall(src))
    if n_dyn:
        src = DYNAMIC.sub("__tsImp(", src)
        src = f"const __tsImp = (s) => window.__tsImport(s, {json.dumps(path)});\n" + src
    return src


def collect(entry):
    modules = {}
    todo = [entry, VENDOR_THREE]
    # include every project module (dynamic imports with computed names, optional modules)
    for dp, _dn, fn in os.walk(os.path.join(ROOT, "src")):
        for f in fn:
            if f.endswith(".js"):
                todo.append(os.path.relpath(os.path.join(dp, f), ROOT).replace("\\", "/"))
    while todo:
        p = todo.pop()
        if p in modules:
            continue
        raw = read(p)
        deps = set()
        if p.startswith("vendor/three/build/") or p.startswith(ADDONS_PREFIX):
            # vendor code: only specifier rewriting (no dynamic-import shim needed unless present)
            out = rewrite_module(raw, p, deps)
        else:
            out = rewrite_module(raw, p, deps)
        modules[p] = out
        for d in deps:
            if d not in modules:
                todo.append(d)
    return modules


BOOT = r"""
(async function () {
  const MODS = __MODS__;
  const GZ = __GZ__;
  const status = (m) => { const el = document.getElementById('introStatus'); if (el) el.textContent = m; };
  async function decode(b64) {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    if (!GZ) return new TextDecoder().decode(bin);
    const ds = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(ds).text();
  }
  try {
    status('Unpacking…');
    const names = Object.keys(MODS);
    const urls = {};
    const texts = await Promise.all(names.map((n) => decode(MODS[n])));
    names.forEach((n, i) => { urls[n] = URL.createObjectURL(new Blob([texts[i]], { type: 'text/javascript' })); });
    const imports = {};
    for (const n of names) imports[n === '__THREE__' ? 'three' : 'app/' + n] = urls[n];
    imports['three'] = urls['__THREE__'];
    const im = document.createElement('script');
    im.type = 'importmap';
    im.textContent = JSON.stringify({ imports });
    document.head.appendChild(im);
    window.__tsImport = (spec, importer) => {
      let s = spec;
      if (s === 'three') return import('three');
      if (s.startsWith('./') || s.startsWith('../')) {
        const base = importer.split('/'); base.pop();
        for (const part of s.split('/')) { if (part === '.' || part === '') continue; if (part === '..') base.pop(); else base.push(part); }
        s = base.join('/');
      }
      return import('app/' + s);
    };
    await import('app/src/main.js');
  } catch (e) {
    window.__fatal = window.__fatal || ('boot: ' + (e && (e.stack || e.message) || e));
    status('Failed to start: ' + (e && e.message || e));
    console.error(e);
  }
})();
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="dist/the-eye.html")
    ap.add_argument("--no-gzip", action="store_true")
    a = ap.parse_args()
    t0 = time.time()

    modules = collect("src/main.js")
    enc = {}
    raw_total = 0
    for p, text in sorted(modules.items()):
        data = text.encode("utf-8")
        raw_total += len(data)
        blob = data if a.no_gzip else gzip.compress(data, 9, mtime=0)
        key = "__THREE__" if p == VENDOR_THREE else p
        enc[key] = base64.b64encode(blob).decode("ascii")

    html = read("index.html")
    # strip the dev-only import map
    html = re.sub(r"<!--DEV:BEGIN-->.*?<!--DEV:END-->", "", html, flags=re.S)
    boot = BOOT.replace("__MODS__", json.dumps(enc, separators=(",", ":"))).replace("__GZ__", "false" if a.no_gzip else "true")
    boot_tag = "<script>" + boot + "</script>"
    marker = re.compile(r"<!--BUILD:SCRIPT-->\s*<script type=\"module\" src=\"[^\"]+\"></script>")
    if not marker.search(html):
        sys.exit("index.html: BUILD marker + module script tag not found")
    html = marker.sub(lambda m: boot_tag, html)

    out = os.path.join(ROOT, a.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write(html)
    print(json.dumps({
        "out": out, "modules": len(modules), "raw_kb": round(raw_total / 1024), "html_kb": round(len(html) / 1024),
        "seconds": round(time.time() - t0, 2),
    }))


if __name__ == "__main__":
    main()
