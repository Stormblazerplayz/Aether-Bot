#!/usr/bin/env python3
"""Builds presets/sound-pack.bin, the sounds Aether's library starts with.

Usage: python3 tools/build_sound_pack.py OUT.bin DIR [DIR ...]
Each DIR holds sound files and a manifest.json: a list of
  {"file": "hit-1.wav", "name": "...", "tags": "space separated or a list", "description": "...", "source": "..."}
Pack layout (read by SoundLibrary::import_pack):
  "AETHSND1\n" + 8 hex digits (length of the list) + "\n" + the list as JSON + the files one after another.
"""
import json, os, sys

def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    out, dirs = sys.argv[1], sys.argv[2:]
    entries, blobs = [], []
    for d in dirs:
        with open(os.path.join(d, "manifest.json"), encoding="utf-8") as f:
            manifest = json.load(f)
        for m in manifest:
            with open(os.path.join(d, m["file"]), "rb") as f:
                data = f.read()
            tags = m.get("tags", [])
            if isinstance(tags, str):
                tags = tags.split()
            entries.append({"name": m["name"], "tags": tags, "description": m.get("description", ""),
                            "source": m["source"], "ext": m["file"].rsplit(".", 1)[-1].lower(), "size": len(data)})
            blobs.append(data)
    head = json.dumps(entries, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with open(out, "wb") as f:
        f.write(b"AETHSND1\n" + ("%08x" % len(head)).encode() + b"\n" + head)
        for b in blobs:
            f.write(b)
    print("%d sounds, %d bytes -> %s" % (len(entries), os.path.getsize(out), out))

if __name__ == "__main__":
    main()
