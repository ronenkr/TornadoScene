#!/usr/bin/env python3
"""Real-time playback test (vsync-limited, audio engine running but muted): plays the film from T for N seconds and reports
frame pacing, hitches (frame intervals > 33 ms with their film times), audio engine state and console problems.

  python tools/play_test.py --t 90 --seconds 40 [--size 1920x1080] [--gpu rtx|intel] [--q auto|high|...] [--noaudio]
"""
import argparse, os, sys, time
os.environ.setdefault("EYE_ANGLE", "d3d11")   # real-time tools: ANGLE-Vulkan stutters (250 ms stalls); stills / bench use the fast-compiling Vulkan default
sys.path.insert(0, os.path.dirname(__file__))
from _common import *
from playwright.sync_api import sync_playwright


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--t", type=float, default=0.0)
    ap.add_argument("--seconds", type=float, default=30.0)
    ap.add_argument("--size", default="1920x1080")
    ap.add_argument("--noaudio", action="store_true")
    ap.add_argument("--nodebug", action="store_true", help="no ?debug=1 (GPU timer queries stall under ANGLE-Vulkan)")
    add_common_args(ap)
    a = ap.parse_args()
    W, H = parse_size(a.size, (1920, 1080))
    res = {"ok": False}
    srv, port = start_server(a.root, 0)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=not a.headful, args=chrome_args(a.gpu, perf=False))
            try:
                ctx = browser.new_context(viewport={"width": W, "height": H}, device_scale_factor=1)
                page = ctx.new_page()
                col = Collector(page)
                extra = {"autostart": 1, "t": a.t, "w": W, "h": H}
                if not a.nodebug:
                    extra["debug"] = 1
                if a.noaudio:
                    extra["noaudio"] = 1
                q = build_query(a, extra)
                page.goto(f"http://127.0.0.1:{port}/{a.entry}?{q}", wait_until="load", timeout=60000)
                page.wait_for_function("(window.__ts && window.__ts.ready === true) || !!window.__fatal", timeout=a.timeout * 1000, polling=250)
                fatal = page.evaluate("window.__fatal || null")
                if fatal:
                    res["error"] = "FATAL: " + str(fatal)
                else:
                    res["init_ms"] = page.evaluate("window.__initMs || null")
                    page.wait_for_timeout(1500)
                    page.evaluate("window.__ts.resetPerf && window.__ts.resetPerf(); window.__ts.hitches.length = 0")
                    samples = []
                    t_end = time.time() + a.seconds
                    while time.time() < t_end:
                        time.sleep(2.0)
                        s = page.evaluate("""() => { const ts = window.__ts; const au = ts.audio; return {
                            film: +(ts.state ? ts.state.t : 0).toFixed(1), fps: ts.perf.fps, p95: ts.perf.p95Ms, p99: ts.perf.p99Ms, res: ts.perf.resScale, q: ts.perf.quality,
                            audioRunning: au ? !!au.running : null, ctxState: au && au.ctx ? au.ctx.state : null } }""")
                        samples.append(s)
                    res["samples"] = samples
                    res["hitches"] = page.evaluate("window.__ts.hitches")
                    res["perf"] = page.evaluate("window.__ts.perf")
                    res["ok"] = True
                res["console"] = [c for c in col.summary() if c["type"] in ("error", "warning") and "X3595" not in c["text"] and "404" not in c["text"]]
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
