"""Builds res/aether.ico from res/src/aether-icon-256.png (the hand-drawn planet with an A, picked by the owner 2026-12-19)."""
from pathlib import Path

from PIL import Image

root = Path(__file__).resolve().parent.parent
src = Image.open(root / "res" / "src" / "aether-icon-256.png").convert("RGBA")
sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
src.save(root / "res" / "aether.ico", format="ICO", sizes=[(s, s) for s in sizes])
print("wrote res/aether.ico", sizes)
