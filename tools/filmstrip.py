#!/usr/bin/env python3
"""Render many frames in ONE page session and tile them into a labelled contact sheet.

  python tools/filmstrip.py --range 0:240:15 | --times 0,20,40  [--size 1280x720] [--tile 480x270]
                            [--cols 4] [--q high] [--gpu rtx] [--out out/film/name.png] [--keep-frames]
"""
import argparse, base64, io, os, sys, time
sys.path.insert(0, os.path.dirname(__file__))
from _common import *
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw, ImageFont


def parse_times(a):
    if a.times:
        return [float(x) for x in a.times.split(",") if x.strip()]
    s, e, st = [float(x) for x in a.range.split(":")]
    out, t = [], s
    while t <= e + 1e-6:
        out.append(round(t, 3))
        t += st
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--times", default="")
    ap.add_argument("--range", default="0:240:15")
    ap.add_argument("--size", default="1280x720")
    ap.add_argument("--tile", default="480x270")
    ap.add_argument("--cols", type=int, default=4)
    ap.add_argument("--out", default="")
    ap.add_argument("--keep-frames", action="store_true")
    add_common_args(ap)
    a = ap.parse_args()
    W, H = parse_size(a.size)
    TW, TH = parse_size(a.tile, (480, 270))
    times = parse_times(a)
    out = os.path.abspath(a.out or os.path.join(ROOT, "out", "film", "film.png"))
    os.makedirs(os.path.dirname(out), exist_ok=True)
    frames_dir = os.path.splitext(out)[0] + "_frames"
    if a.keep_frames:
        os.makedirs(frames_dir, exist_ok=True)
    res = {"ok": False, "out": out, "times": times}
    srv, port = start_server(a.root, 0)
    tiles = []
    t0 = time.time()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=not a.headful, args=chrome_args(a.gpu))
            try:
                ctx = browser.new_context(viewport={"width": W, "height": H}, device_scale_factor=1)
                page = ctx.new_page()
                col = Collector(page)
                q = build_query(a, {"still": 1, "t": times[0], "w": W, "h": H, "noaudio": 1})
                page.goto(f"http://127.0.0.1:{port}/{a.entry}?{q}", wait_until="load", timeout=60000)
                page.wait_for_function("window.__stillReady === true || !!window.__fatal", timeout=a.timeout * 1000, polling=250)
                fatal = page.evaluate("window.__fatal || null")
                if fatal:
                    res["error"] = "FATAL: " + str(fatal)
                else:
                    res["init_ms"] = page.evaluate("window.__initMs || null")
                    for t in times:
                        data = page.evaluate("(a) => window.__ts.grab(a[0], {w:a[1], h:a[2]})", [t, W, H])
                        img = Image.open(io.BytesIO(base64.b64decode(data.split(",", 1)[1]))).convert("RGB")
                        if a.keep_frames:
                            img.save(os.path.join(frames_dir, f"t{t:08.2f}.png"))
                        tiles.append((t, img.resize((TW, TH), Image.LANCZOS)))
                    res["renderer"] = page.evaluate("(window.__ts && window.__ts.perf && window.__ts.perf.renderer) || null")
                res["console"] = col.summary()
                res["errors"] = col.errors
            finally:
                browser.close()
    except Exception as ex:
        res["error"] = repr(ex)[:800]
    finally:
        srv.shutdown()
    if tiles:
        cols = max(1, min(a.cols, len(tiles)))
        rows = (len(tiles) + cols - 1) // cols
        sheet = Image.new("RGB", (cols * TW, rows * TH), (8, 8, 10))
        try:
            font = ImageFont.load_default(size=max(12, TH // 18))
        except Exception:
            font = ImageFont.load_default()
        for i, (t, im) in enumerate(tiles):
            x, y = (i % cols) * TW, (i // cols) * TH
            sheet.paste(im, (x, y))
            d = ImageDraw.Draw(sheet)
            label = f"t={t:g}s"
            d.rectangle([x + 4, y + 4, x + 12 + len(label) * (TH // 30 + 4), y + 8 + TH // 14], fill=(0, 0, 0))
            d.text((x + 8, y + 5), label, fill=(255, 235, 170), font=font)
        sheet.save(out)
        res["ok"] = True
    res["total_s"] = round(time.time() - t0, 1)
    emit(res)
    sys.exit(0 if res["ok"] else 1)


if __name__ == "__main__":
    main()
