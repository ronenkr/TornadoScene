#!/usr/bin/env python3
"""Launch THE EYE in its own Chrome / Edge window (separate profile, discrete GPU preferred, autoplay allowed).

  python tools/play.py [--serve] [--rebuild] [--vulkan]

The single-file build (dist/the-eye.html) is (re)built automatically when it is missing or older than the sources.
First start: Chrome compiles the storm shader for your GPU (about a minute with the default Direct3D 11 backend; the page shows a progress
message); the funnel part of that shader keeps compiling in the background during the first seconds of the film.
--vulkan: ANGLE-Vulkan compiles ~5x faster but stutters in real time on some systems (experimental).
"""
import argparse, glob, os, shutil, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def find_browser():
    cands = []
    for env in ("ProgramFiles", "ProgramFiles(x86)", "LocalAppData"):
        base = os.environ.get(env)
        if base:
            cands += [Path(base, "Google/Chrome/Application/chrome.exe"), Path(base, "Microsoft/Edge/Application/msedge.exe")]
    cands += [Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), Path("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")]
    for n in ("google-chrome", "chrome", "chromium", "microsoft-edge"):
        w = shutil.which(n)
        if w:
            cands.append(Path(w))
    for c in cands:
        if c.exists():
            return str(c)
    return None


def newest_source_mtime():
    m = (ROOT / "index.html").stat().st_mtime
    for f in glob.glob(str(ROOT / "src" / "**" / "*.js"), recursive=True):
        m = max(m, os.path.getmtime(f))
    return m


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--vulkan", action="store_true", help="experimental: ANGLE-Vulkan backend (fast compile, may stutter)")
    ap.add_argument("--serve", action="store_true", help="serve the project over http://127.0.0.1:8765 instead of using dist/the-eye.html")
    ap.add_argument("--rebuild", action="store_true", help="force rebuilding dist/the-eye.html")
    a = ap.parse_args()

    exe = find_browser()
    if not exe:
        sys.exit("No Chrome / Edge found. Open dist/the-eye.html in a Chromium-based browser instead.")

    server = None
    if a.serve:
        server = subprocess.Popen([sys.executable, str(ROOT / "tools" / "serve.py"), "--port", "8765"])
        url = "http://127.0.0.1:8765/index.html"
    else:
        dist = ROOT / "dist" / "the-eye.html"
        if a.rebuild or not dist.exists() or dist.stat().st_mtime < newest_source_mtime():
            print("building dist/the-eye.html ...")
            subprocess.check_call([sys.executable, str(ROOT / "tools" / "pack.py")])
        url = dist.as_uri()

    profile = Path(tempfile.gettempdir()) / "the-eye-browser-profile"
    flags = [
        f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check", "--ignore-gpu-blocklist", "--force_high_performance_gpu",
        "--autoplay-policy=no-user-gesture-required", "--window-size=1600,900", f"--app={url}",
    ]
    if a.vulkan:
        flags.insert(0, "--use-angle=vulkan")
    print("launching:", exe)
    proc = subprocess.Popen([exe] + flags)
    try:
        proc.wait()
    finally:
        if server:
            server.terminate()


if __name__ == "__main__":
    main()
