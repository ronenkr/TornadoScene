#!/usr/bin/env python3
"""Blocking GPU benchmark: whole-frame and per-pass milliseconds at several film times.

  python tools/bench.py --times 8,60,100,124,150,190 [--size 1920x1080] [--q high] [--gpu rtx|intel]
                        [--params "mods=wheat,terrain&atmo=a"] [--n 30]

Uses window.__ts.bench (gl.finish() around every pass, so numbers are real GPU+CPU time, not queue time).
Prints one JSON object: rows[{t, frameMs, passes{shadow,scene,atmo,overlay,dof,bloom,final}}], renderer, console errors.
Run it with nothing else using the GPU (other Chrome instances skew the numbers).
"""
import argparse, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from _common import *
from playwright.sync_api import sync_playwright


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--times", default="8,60,100,124,150,190")
    ap.add_argument("--size", default="1920x1080")
    ap.add_argument("--n", type=int, default=30)
    add_common_args(ap)
    a = ap.parse_args()
    W, H = parse_size(a.size, (1920, 1080))
    times = [float(x) for x in a.times.split(",") if x.strip()]
    res = {"ok": False, "rows": []}
    srv, port = start_server(a.root, 0)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=not a.headful, args=chrome_args(a.gpu, perf=True))
            try:
                ctx = browser.new_context(viewport={"width": W, "height": H}, device_scale_factor=1)
                page = ctx.new_page()
                col = Collector(page)
                q = build_query(a, {"still": 1, "t": times[0], "w": W, "h": H, "noaudio": 1, "frames": 1, "debug": 1})
                page.goto(f"http://127.0.0.1:{port}/{a.entry}?{q}", wait_until="load", timeout=60000)
                page.wait_for_function("window.__stillReady === true || !!window.__fatal", timeout=a.timeout * 1000, polling=250)
                fatal = page.evaluate("window.__fatal || null")
                if fatal:
                    res["error"] = "FATAL: " + str(fatal)
                else:
                    res["init_ms"] = page.evaluate("window.__initMs || null")
                    for t in times:
                        row = page.evaluate("(a) => window.__ts.bench(a[0], {w: a[1], h: a[2], n: a[3]})", [t, W, H, a.n])
                        res["rows"].append(row)
                    res["ok"] = True
                res["console"] = [c for c in col.summary() if c["type"] in ("error", "warning") and "404" not in c["text"] and "X3595" not in c["text"]]
                res["errors"] = col.errors
            finally:
                browser.close()
    except Exception as ex:
        res["error"] = repr(ex)[:800]
    finally:
        srv.shutdown()
    emit(res)
    sys.exit(0 if res["ok"] else 1)


if __name__ == "__main__":
    main()
