#!/usr/bin/env python3
"""Offline-render the whole soundtrack in the browser and analyse it (no numpy needed).

  python tools/audio_report.py [--seconds 240] [--sr 44100] [--out out/audio] [--wav]

Writes <out>/spectrogram.png, <out>/envelope.png, <out>/summary.json (+ render.wav with --wav).
Page contract: `await window.__ts.renderAudioOffline(seconds, sampleRate)` -> {sampleRate, length, channels:[Float32Array,..]}
"""
import argparse, base64, os, sys, time, wave
sys.path.insert(0, os.path.dirname(__file__))
from _common import *
from playwright.sync_api import sync_playwright


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seconds", type=float, default=240.0)
    ap.add_argument("--sr", type=int, default=44100)
    ap.add_argument("--out", default=os.path.join(ROOT, "out", "audio"))
    ap.add_argument("--wav", action="store_true")
    add_common_args(ap)
    a = ap.parse_args()
    out = os.path.abspath(a.out)
    os.makedirs(out, exist_ok=True)
    res = {"ok": False}
    srv, port = start_server(a.root, 0)
    t0 = time.time()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=not a.headful, args=chrome_args(a.gpu))
            try:
                ctx = browser.new_context(viewport={"width": 640, "height": 360})
                page = ctx.new_page()
                col = Collector(page)
                q = build_query(a, {"audiotest": 1, "noaudio": 1, "w": 640, "h": 360})
                page.goto(f"http://127.0.0.1:{port}/{a.entry}?{q}", wait_until="load", timeout=60000)
                page.wait_for_function("(window.__ts && window.__ts.audioReady === true) || !!window.__fatal", timeout=a.timeout * 1000, polling=250)
                if page.evaluate("window.__fatal || null"):
                    res["error"] = "FATAL: " + str(page.evaluate("window.__fatal"))
                elif not page.evaluate("!!(window.__ts && window.__ts.renderAudioOffline)"):
                    res["error"] = "window.__ts.renderAudioOffline is missing"
                    emit(res); sys.exit(2)
                else:
                    t1 = time.time()
                    page.evaluate("async (a) => { window.__audio = await window.__ts.renderAudioOffline(a[0], a[1]); }", [a.seconds, a.sr])
                    res["render_s"] = round(time.time() - t1, 1)
                    page.add_script_tag(path=os.path.join(ROOT, "tools", "audio_analysis.js"))
                    r = page.evaluate("async () => await window.__analyzeAudio(window.__audio, {})")
                    with open(os.path.join(out, "spectrogram.png"), "wb") as f:
                        f.write(base64.b64decode(r["spectrogramPNG"].split(",", 1)[1]))
                    with open(os.path.join(out, "envelope.png"), "wb") as f:
                        f.write(base64.b64decode(r["envelopePNG"].split(",", 1)[1]))
                    summ = r["summary"]
                    import json
                    with open(os.path.join(out, "summary.json"), "w") as f:
                        json.dump(summ, f, indent=1)
                    # compact per-10s table
                    tab = []
                    ps = summ["perSecond"]
                    mom = summ["momentaryLUFSPerSecond"]
                    for s0 in range(0, len(ps), 10):
                        chunk = ps[s0:s0 + 10]
                        tab.append({"t": f"{s0}-{s0 + len(chunk)}s", "peak": max(max(c["peakL"], c["peakR"]) for c in chunk),
                                    "rms": round(sum(max(c["rmsL"], c["rmsR"]) for c in chunk) / len(chunk), 1),
                                    "momLUFS": max(mom[s0:s0 + 10])})
                    res.update({"ok": True, "spectrogram": os.path.join(out, "spectrogram.png"), "envelope": os.path.join(out, "envelope.png"),
                                "integratedLUFS": summ["integratedLUFS"], "peakDBFS": summ["peakDBFS"], "loudnessRangeLU": summ.get("loudnessRangeLU"),
                                "clippedSamples": summ["clippedSamples"], "nanCount": summ["nanCount"], "stereoCorrelation": summ["stereoCorrelation"],
                                "silenceGaps": summ["silenceGaps"], "warnings": summ["warnings"], "per10s": tab})
                    if a.wav:
                        total = page.evaluate("window.__audio.length")
                        sr = page.evaluate("window.__audio.sampleRate")
                        path = os.path.join(out, "render.wav")
                        with wave.open(path, "wb") as w:
                            w.setnchannels(2); w.setsampwidth(2); w.setframerate(sr)
                            step = 1 << 20
                            for s in range(0, total, step):
                                b64 = page.evaluate("(a) => window.__wavChunk(window.__audio, a[0], a[1])", [s, step])
                                w.writeframes(base64.b64decode(b64))
                        res["wav"] = path
                res["console"] = col.summary()
                res["errors"] = col.errors
            finally:
                browser.close()
    except Exception as ex:
        res["error"] = repr(ex)[:800]
    finally:
        srv.shutdown()
    res["total_s"] = round(time.time() - t0, 1)
    emit(res)
    sys.exit(0 if res["ok"] else 1)


if __name__ == "__main__":
    main()
