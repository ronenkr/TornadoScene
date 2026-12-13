#!/usr/bin/env python3
"""Fetch third-party runtime dependencies into ./vendor (no Node/npm needed).

Currently: three.js (exact pinned version) from the npm registry.
The tarball's SHA-512 is verified against the registry's `dist.integrity`
before anything is extracted; extraction is path-traversal safe.

Usage:  python tools/fetch_deps.py [--force]
"""
import argparse, base64, hashlib, io, json, os, shutil, sys, tarfile, urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
VENDOR = os.path.join(ROOT, "vendor")
THREE_VERSION = "0.187.0"
REGISTRY = "https://registry.npmjs.org"

# Which parts of the package we keep (everything else is skipped to keep vendor/ small).
KEEP_PREFIXES = ("package/build/", "package/examples/jsm/", "package/LICENSE", "package/package.json")


def http_get(url, timeout=120):
    req = urllib.request.Request(url, headers={"User-Agent": "tornado-scene-fetch/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def fetch_npm(name, version):
    meta = json.loads(http_get(f"{REGISTRY}/{name}/{version}"))
    dist = meta["dist"]
    print(f"[fetch] {name}@{version} tarball: {dist['tarball']}")
    data = http_get(dist["tarball"], timeout=600)
    integrity = dist.get("integrity", "")
    if not integrity.startswith("sha512-"):
        raise SystemExit(f"[fetch] no sha512 integrity in registry metadata for {name}@{version}")
    expected = base64.b64decode(integrity[len("sha512-"):])
    actual = hashlib.sha512(data).digest()
    if expected != actual:
        raise SystemExit(f"[fetch] INTEGRITY MISMATCH for {name}@{version}; refusing to extract")
    print(f"[fetch] integrity OK ({len(data)/1e6:.1f} MB)")
    return data


def safe_extract(data, dest, keep_prefixes):
    dest = os.path.abspath(dest)
    n = 0
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tf:
        for m in tf:
            if not m.isfile():
                continue
            if not m.name.startswith(keep_prefixes):
                continue
            rel = m.name[len("package/"):]
            target = os.path.abspath(os.path.join(dest, rel))
            if not target.startswith(dest + os.sep):
                raise SystemExit(f"[fetch] unsafe path in tarball: {m.name}")
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with tf.extractfile(m) as src, open(target, "wb") as out:
                shutil.copyfileobj(src, out)
            n += 1
    return n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    dest = os.path.join(VENDOR, "three")
    marker = os.path.join(dest, ".version")
    if not args.force and os.path.exists(marker) and open(marker).read().strip() == THREE_VERSION:
        print(f"[fetch] three@{THREE_VERSION} already present in vendor/three")
        return
    data = fetch_npm("three", THREE_VERSION)
    if os.path.isdir(dest):
        shutil.rmtree(dest)
    os.makedirs(dest, exist_ok=True)
    n = safe_extract(data, dest, KEEP_PREFIXES)
    with open(marker, "w") as f:
        f.write(THREE_VERSION)
    print(f"[fetch] extracted {n} files into {os.path.relpath(dest, ROOT)}")


if __name__ == "__main__":
    main()
