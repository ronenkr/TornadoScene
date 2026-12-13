import sys, json, math
sys.path.insert(0, __import__("os").path.dirname(__file__))
from _common import *
from playwright.sync_api import sync_playwright
srv, port = start_server(ROOT, 0)
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome", headless=True, args=chrome_args("rtx"))
    pg = b.new_context(viewport={"width":320,"height":180}, device_scale_factor=1).new_page()
    pg.goto(f"http://127.0.0.1:{port}/index.html?still=1&t=1&w=320&h=180&noaudio=1&frames=1&mods=terrain&noatmo=1", wait_until="load")
    pg.wait_for_function("window.__stillReady === true || !!window.__fatal", timeout=120000, polling=250)
    rows = pg.evaluate("""() => { const ts = window.__ts, tl = ts.timeline, s = ts.state; const out = [];
        for (let t = 0; t <= 240; t += 0.5) { tl.evaluate(t, s); const c = s.cam;
          const d = [c.target.x - c.pos.x, c.target.y - c.pos.y, c.target.z - c.pos.z]; const L = Math.hypot(...d);
          out.push([t, c.pos.x, c.pos.y, c.pos.z, d[0]/L, d[1]/L, d[2]/L, c.fov, c.pos.y - (0)]); }
        return out; }""")
    b.close()
srv.shutdown()
# angular speed of the view direction and positional speed
prev = None
flags = []
for r in rows:
    t, x, y, z, dx, dy, dz, fov, _ = r
    if prev:
        dt = t - prev[0]
        ang = math.degrees(math.acos(max(-1, min(1, dx*prev[4] + dy*prev[5] + dz*prev[6]))))/dt
        spd = math.dist((x,y,z), prev[1:4])/dt
        pitch = math.degrees(math.asin(dy))
        flags.append((t, round(ang,1), round(spd,1), round(pitch,1), round(fov,1)))
    prev = r
print("t  deg/s  m/s  pitch  fov   (rows where angular speed > 6 deg/s or position speed > 15 m/s)")
for f in flags:
    if f[1] > 6 or f[2] > 15: print(f)
print('max ang speed', max(f[1] for f in flags), 'max pos speed', max(f[2] for f in flags))
