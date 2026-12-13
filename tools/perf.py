#!/usr/bin/env python3
"""Real-time performance probe: plays the film from T for N seconds and reports frame stats.

  python tools/perf.py --t 100 --seconds 8 [--size 1920x1080] [--q auto|low|med|high|ultra] [--gpu rtx|intel]
"""
import argparse, os, sys, time
os.environ.setdefault("EYE_ANGLE", "d3d11")   # real-time tools: ANGLE-Vulkan stutters (250 ms stalls); stills / bench use the fast-compiling Vulkan default
sys.path.insert(0, os.path.dirname(__file__))
from _common import *
from playwright.sync_api import sync_playwright


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--t", type=float, default=0.0)
    ap.add_argument("--seconds", type=float, default=8.0)
    ap.add_argument("--size", default="1920x1080")
    add_common_args(ap)
    a = ap.parse_args()
    W, H = parse_size(a.size, (1920, 1080))
    res = {"ok": False}
    srv, port = start_server(a.root, 0)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=not a.headful, args=chrome_args(a.gpu, perf=True))
            try:
                ctx = browser.new_context(viewport={"width": W, "height": H}, device_scale_factor=1)
                page = ctx.new_page()
                col = Collector(page)
                q = build_query(a, {"autostart": 1, "noaudio": 1, "debug": 1, "uncapped": 1, "t": a.t, "w": W, "h": H})
                page.goto(f"http://127.0.0.1:{port}/{a.entry}?{q}", wait_until="load", timeout=60000)
                page.wait_for_function("(window.__ts && window.__ts.ready === true) || !!window.__fatal", timeout=a.timeout * 1000, polling=250)
                fatal = page.evaluate("window.__fatal || null")
                if fatal:
                    res["error"] = "FATAL: " + str(fatal)
                else:
                    res["init_ms"] = page.evaluate("window.__initMs || null")
                    page.evaluate("window.__ts.resetPerf && window.__ts.resetPerf()")
                    time.sleep(a.seconds)
                    res["perf"] = page.evaluate("window.__ts.perf")
                    res["film_time_end"] = page.evaluate("window.__ts.state ? window.__ts.state.t : null")
                    res["ok"] = True
                res["console"] = col.summary()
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
