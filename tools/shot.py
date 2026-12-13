#!/usr/bin/env python3
"""Render ONE deterministic frame of the app at film time T and save it as PNG.

  python tools/shot.py --t 120 [--size 1280x720] [--q high] [--gpu rtx|intel|auto]
                       [--out out/shots/name.png] [--params "mods=wheat&debug=1"]
                       [--cam "x,y,z,tx,ty,tz,fov"]   (use --cam=VALUE when the value starts with '-')

Prints one JSON object (ok, out, timings, renderer, console, errors, perf). Exit code 0 if ok.
A frame that comes back all black (transient GPU hiccups / driver resets happen when several Chrome instances
share the GPU) is retried automatically up to --retries times; "attempts" and "warning" report what happened.
"""
import argparse, base64, os, sys, time
sys.path.insert(0, os.path.dirname(__file__))
from _common import *
from playwright.sync_api import sync_playwright


def capture(a, W, H, out):
    res = {"ok": False, "out": out}
    srv, port = start_server(a.root, 0)
    t0 = time.time()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=not a.headful, args=chrome_args(a.gpu))
            try:
                ctx = browser.new_context(viewport={"width": W, "height": H}, device_scale_factor=1)
                page = ctx.new_page()
                col = Collector(page)
                q = build_query(a, {"still": 1, "t": a.t, "w": W, "h": H, "noaudio": 1})
                page.goto(f"http://127.0.0.1:{port}/{a.entry}?{q}", wait_until="load", timeout=60000)
                try:
                    page.wait_for_function("window.__stillReady === true || !!window.__fatal", timeout=a.timeout * 1000, polling=250)
                except Exception as ex:
                    res["error"] = "timeout waiting for __stillReady: " + str(ex)[:200]
                fatal = page.evaluate("window.__fatal || null")
                res["init_ms"] = page.evaluate("window.__initMs || null")
                if fatal:
                    res["error"] = "FATAL: " + str(fatal)
                else:
                    t1 = time.time()
                    data = page.evaluate("(a) => (window.__ts && window.__ts.grab) ? window.__ts.grab(a[0], {w:a[1], h:a[2]}) : null", [a.t, W, H])
                    res["grab_ms"] = round((time.time() - t1) * 1000)
                    if data and data.startswith("data:image/png;base64,"):
                        with open(out, "wb") as f:
                            f.write(base64.b64decode(data.split(",", 1)[1]))
                        res["ok"] = True
                    else:
                        page.screenshot(path=out)
                        res["ok"] = True
                        res["note"] = "used page.screenshot fallback (no __ts.grab)"
                res["renderer"] = page.evaluate("(window.__ts && window.__ts.perf && window.__ts.perf.renderer) || null")
                res["perf"] = page.evaluate("(window.__ts && window.__ts.perf) || null")
                res["console"] = col.summary()
                res["errors"] = col.errors
            finally:
                browser.close()
    except Exception as ex:
        res["error"] = (res.get("error", "") + " | " + repr(ex))[:800]
    finally:
        srv.shutdown()
    res["total_s"] = round(time.time() - t0, 1)
    return res


def luma_stats(path):
    try:
        from PIL import Image, ImageStat
        st = ImageStat.Stat(Image.open(path).convert("L"))
        return st.mean[0]
    except Exception:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--t", type=float, default=0.0)
    ap.add_argument("--size", default="1280x720")
    ap.add_argument("--out", default="")
    ap.add_argument("--retries", type=int, default=2, help="re-captures when the frame is all black")
    add_common_args(ap)
    a = ap.parse_args()
    W, H = parse_size(a.size)
    out = a.out or os.path.join(ROOT, "out", "shots", f"shot_t{a.t:07.2f}.png")
    out = os.path.abspath(out)
    os.makedirs(os.path.dirname(out), exist_ok=True)

    res = {}
    for attempt in range(1, a.retries + 2):
        res = capture(a, W, H, out)
        res["attempts"] = attempt
        black = False
        if res.get("ok") and os.path.exists(out):
            m = luma_stats(out)
            if m is not None:
                res["mean_luma"] = round(m, 1)
                black = m < 3.0 and a.t > 3.5
        if not black:
            res.pop("warning", None)
            break
        res["warning"] = "BLACK FRAME (mean luma < 3) after %d attempt(s): transient GPU glitch if re-runs differ, else a real bug" % attempt
    emit(res)
    sys.exit(0 if res["ok"] and not res.get("errors") and not res.get("warning") else 1)


if __name__ == "__main__":
    main()
