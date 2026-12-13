#!/usr/bin/env python3
"""Static dev server for the project (no Node needed).

    python tools/serve.py [--port 8765] [--open]

then browse to http://127.0.0.1:8765/  (ES modules + import map need http://, not file://).
"""
import argparse, os, sys, time, webbrowser
sys.path.insert(0, os.path.dirname(__file__))
from _common import ROOT, start_server


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--root", default=ROOT)
    ap.add_argument("--open", action="store_true", help="open the default browser")
    a = ap.parse_args()
    srv, port = start_server(a.root, a.port)
    url = f"http://127.0.0.1:{port}/"
    print(f"Serving {a.root}\n  -> {url}\nCtrl+C to stop.")
    if a.open:
        webbrowser.open(url)
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        srv.shutdown()


if __name__ == "__main__":
    main()
