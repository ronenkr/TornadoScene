"""Shared helpers for the tools/*.py scripts (server, browser launch, CLI bits)."""
import functools, http.server, mimetypes, os, socketserver, sys, threading, json, time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

for _ext, _mt in (
    (".js", "text/javascript"), (".mjs", "text/javascript"), (".wasm", "application/wasm"),
    (".json", "application/json"), (".glsl", "text/plain"), (".map", "application/json"),
    (".svg", "image/svg+xml"), (".webp", "image/webp"),
):
    mimetypes.add_type(_mt, _ext)


class _Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, max-age=0")
        super().end_headers()

    def log_message(self, *a, **k):  # quiet
        pass


class _Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def start_server(root=ROOT, port=0):
    """Start a static server on a background thread. Returns (server, port)."""
    handler = functools.partial(_Handler, directory=root)
    srv = _Server(("127.0.0.1", port), handler)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    return srv, srv.server_address[1]


def chrome_args(gpu="auto", perf=False):
    args = [
        "--use-angle=" + os.environ.get("EYE_ANGLE", "vulkan"),   # default vulkan: ANGLE/D3D11 needs ~70 s to compile the storm march shader (FXC), Vulkan ~1 s; EYE_ANGLE=d3d11 tests the default-browser path
        "--ignore-gpu-blocklist",
        "--enable-gpu-rasterization",
        "--autoplay-policy=no-user-gesture-required",
        "--hide-scrollbars",
        "--mute-audio",
    ]
    if gpu == "rtx":
        args.append("--force_high_performance_gpu")
    if perf:
        args += ["--disable-gpu-vsync", "--disable-frame-rate-limit"]
    return args


def add_common_args(ap):
    ap.add_argument("--gpu", default="rtx", choices=["rtx", "intel", "auto"], help="rtx = force discrete GPU; intel/auto = browser default (iGPU on this laptop)")
    ap.add_argument("--q", default="auto", help="quality tier: auto|low|med|high|ultra")
    ap.add_argument("--params", default="", help='extra query string, e.g. "mods=wheat,terrain&debug=1"')
    ap.add_argument("--cam", default="", help="camera override x,y,z,tx,ty,tz,fov")
    ap.add_argument("--root", default=ROOT, help="directory to serve (default: project root)")
    ap.add_argument("--entry", default="index.html")
    ap.add_argument("--timeout", type=float, default=240.0)
    ap.add_argument("--headful", action="store_true")


def build_query(args, extra):
    parts = [f"q={args.q}"]
    for k, v in extra.items():
        parts.append(f"{k}={v}")
    if args.cam:
        parts.append(f"cam={args.cam}")
    if args.params:
        parts.append(args.params.lstrip("?&"))
    return "&".join(parts)


class Collector:
    """Collects console messages / page errors from a Playwright page, with de-duplication."""

    def __init__(self, page):
        self.msgs = {}
        self.errors = []
        page.on("console", self._on_console)
        page.on("pageerror", lambda e: self.errors.append(str(e)[:1500]))
        page.on("crash", lambda *_: self.errors.append("PAGE CRASHED"))

    def _on_console(self, m):
        key = (m.type, m.text[:600])
        self.msgs[key] = self.msgs.get(key, 0) + 1

    def summary(self, limit=60):
        out = []
        for (t, text), n in list(self.msgs.items())[:limit]:
            out.append({"type": t, "text": text, "count": n})
        return out

    def error_msgs(self):
        return [m for m in self.summary(400) if m["type"] in ("error",)]


def parse_size(s, default=(1280, 720)):
    try:
        w, h = s.lower().split("x")
        return int(w), int(h)
    except Exception:
        return default


def emit(obj):
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(obj, indent=1, ensure_ascii=False))
