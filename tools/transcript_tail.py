#!/usr/bin/env python3
"""Print the tail of a (huge) agent transcript .jsonl as compact text, to hand work over between engineers.

  python tools/transcript_tail.py <transcript.jsonl> [--n 40] [--chars 1400] [--grep WORD]

Shows the last N assistant messages (text + a one-line summary of each tool call) and short snippets of tool results
(images / base64 are dropped). Reads only the last ~6 MB of the file, so it is fast even for 25 MB transcripts.
"""
import argparse, json, os, sys


def clip(s, n):
    s = " ".join(str(s).split())
    return s if len(s) <= n else s[: n - 1] + "…"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("path")
    ap.add_argument("--n", type=int, default=40)
    ap.add_argument("--chars", type=int, default=1400)
    ap.add_argument("--grep", default="")
    ap.add_argument("--tail-mb", type=float, default=6.0)
    a = ap.parse_args()
    size = os.path.getsize(a.path)
    with open(a.path, "rb") as f:
        f.seek(max(0, size - int(a.tail_mb * 1024 * 1024)))
        raw = f.read().decode("utf-8", errors="replace")
    lines = raw.split("\n")[1:]  # first line may be partial
    out = []
    for ln in lines:
        ln = ln.strip()
        if not ln:
            continue
        try:
            o = json.loads(ln)
        except Exception:
            continue
        msg = o.get("message") or {}
        role = msg.get("role") or o.get("type")
        content = msg.get("content")
        if isinstance(content, str):
            parts = [("text", content)]
        else:
            parts = []
            for b in content or []:
                t = b.get("type")
                if t == "text":
                    parts.append(("text", b.get("text", "")))
                elif t == "tool_use":
                    inp = b.get("input", {})
                    desc = inp.get("description") or inp.get("command") or inp.get("file_path") or inp.get("pattern") or json.dumps(inp)[:160]
                    parts.append(("tool", f"{b.get('name')}: {desc}"))
                elif t == "tool_result":
                    c = b.get("content")
                    if isinstance(c, list):
                        c = " ".join(x.get("text", "") for x in c if isinstance(x, dict) and x.get("type") == "text")
                    parts.append(("result", c or ""))
        for kind, text in parts:
            if kind == "result" and not text:
                continue
            out.append((role, kind, text))
    if a.grep:
        out = [x for x in out if a.grep.lower() in x[2].lower()]
    for role, kind, text in out[-a.n:]:
        tag = {"text": "SAY" if role == "assistant" else "USER", "tool": "CALL", "result": "OUT"}[kind]
        print(f"[{tag}] {clip(text, a.chars if kind != 'result' else min(a.chars, 500))}")


if __name__ == "__main__":
    main()
