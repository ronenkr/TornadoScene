#!/usr/bin/env python3
"""Dev helper for the birds-particles task: many INTEGRATED stills in ONE page session (init ~16 s once, ~0.2 s per grab).

  python notes/birds-particles_ms.py --spec "8,12,40" [--size 960x540] [--params "x=1"] [--sheet out/shots/birds/sheet.png --cols 3]
  --spec items are comma separated: T  |  T@x,y,z,tx,ty,tz,fov[,aperture]   (camera override for that item)
                                    T#js:<expr>  evaluated in the page before the grab (e.g. T#js:window.dbg=1)
  --pre "js"   run once after init (e.g. flip a module uniform); --names a,b,c  file stems; --outdir out/shots/birds
"""
import argparse, base64, io, os, sys, time, json
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
from _common import *
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw

PATCH = """() => { const tl = __ts.timeline, orig = tl.evaluate.bind(tl);
  tl.evaluate = (t, s) => { const r = orig(t, s); const o = window.__camOv;
    if (o) { s.cam.pos.set(o[0], o[1], o[2]); s.cam.target.set(o[3], o[4], o[5]); if (o[6]) s.cam.fov = o[6]; s.cam.roll = 0; if (o[7] !== undefined) s.cam.aperture = o[7]; }
    return r; }; }"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--spec", required=True)
    ap.add_argument("--size", default="960x540")
    ap.add_argument("--outdir", default="out/shots/birds")
    ap.add_argument("--prefix", default="ms")
    ap.add_argument("--pre", default="")
    ap.add_argument("--eval", default="", help="JS expression evaluated after init; JSON result is printed")
    ap.add_argument("--sheet", default="")
    ap.add_argument("--cols", type=int, default=3)
    ap.add_argument("--tile", default="")
    add_common_args(ap)
    a = ap.parse_args()
    W, H = parse_size(a.size)
    items = []
    for raw in a.spec.split(","):
        pass
    # spec parsing: items separated by ';' (camera values contain commas)
    for raw in a.spec.split(";"):
        raw = raw.strip()
        if not raw:
            continue
        js = None
        if "#js:" in raw:
            raw, js = raw.split("#js:", 1)
        cam = None
        if "@" in raw:
            raw, c = raw.split("@", 1)
            cam = [float(x) for x in c.split(",")]
        items.append((float(raw), cam, js))
    os.makedirs(a.outdir, exist_ok=True)
    srv, port = start_server(a.root, 0)
    outs = []
    t0 = time.time()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=not a.headful, args=chrome_args(a.gpu))
            try:
                ctx = browser.new_context(viewport={"width": W, "height": H}, device_scale_factor=1)
                page = ctx.new_page()
                col = Collector(page)
                q = build_query(a, {"still": 1, "t": items[0][0], "w": W, "h": H, "noaudio": 1})
                page.goto(f"http://127.0.0.1:{port}/{a.entry}?{q}", wait_until="load", timeout=60000)
                page.wait_for_function("window.__stillReady === true || !!window.__fatal", timeout=a.timeout * 1000, polling=250)
                fatal = page.evaluate("window.__fatal || null")
                if fatal:
                    print("FATAL", fatal)
                    return 1
                page.evaluate(PATCH)
                if a.pre:
                    page.evaluate(a.pre)
                if a.eval:
                    print("EVAL", json.dumps(page.evaluate(a.eval))[:6000])
                for i, (t, cam, js) in enumerate(items):
                    page.evaluate("(c) => { window.__camOv = c; }", cam)
                    if js:
                        page.evaluate(js)
                    out = os.path.join(a.outdir, f"{a.prefix}_{i:02d}_t{t:g}.png")
                    for attempt in range(4):
                        data = page.evaluate("(a) => window.__ts.grab(a[0], {w:a[1], h:a[2]})", [t, W, H])
                        raw = base64.b64decode(data.split(",", 1)[1])
                        with open(out, "wb") as f:
                            f.write(raw)
                        im = Image.open(io.BytesIO(raw)).convert("L").resize((96, 54))
                        px = list(im.getdata())
                        black = sum(1 for v in px if v < 3) / len(px)
                        if black < 0.30 or t < 3.5:
                            break
                        print("  retry (black fraction %.2f) t=%g" % (black, t))
                    outs.append((out, t))
                res = {"console": [m for m in col.summary() if m["type"] in ("error", "warning") or "particles" in m["text"] or "birds" in m["text"]], "errors": col.errors}
                print(json.dumps(res, indent=1)[:3000])
            finally:
                browser.close()
    finally:
        srv.shutdown()
    if a.sheet and outs:
        TW, TH = parse_size(a.tile, (W, H)) if a.tile else (W, H)
        cols = a.cols
        rows = (len(outs) + cols - 1) // cols
        sheet = Image.new("RGB", (cols * TW, rows * TH), (0, 0, 0))
        for k, (o, t) in enumerate(outs):
            im = Image.open(o).convert("RGB").resize((TW, TH), Image.LANCZOS)
            d = ImageDraw.Draw(im)
            d.text((6, 4), f"t={t:g}", fill=(255, 255, 0))
            sheet.paste(im, ((k % cols) * TW, (k // cols) * TH))
        sheet.save(a.sheet)
        print("sheet", a.sheet)
    print("done in %.1fs" % (time.time() - t0), [o for o, _ in outs])
    return 0


if __name__ == "__main__":
    sys.exit(main())
