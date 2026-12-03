"""Draws res/aether.ico: the same orb as the page (.orb in web/styles.css)."""
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

STOPS = [(0.0, (57, 229, 196)), (1 / 3, (77, 141, 255)), (2 / 3, (124, 245, 160)), (1.0, (57, 229, 196))]


def colour_at(t):
    for (a, ca), (b, cb) in zip(STOPS, STOPS[1:]):
        if a <= t <= b:
            k = (t - a) / (b - a)
            return tuple(round(ca[i] + (cb[i] - ca[i]) * k) for i in range(3))
    return STOPS[-1][1]


def orb(size=1024):
    ramp = [colour_at(i / 719) for i in range(720)]
    img = Image.new("RGBA", (size, size))
    px = img.load()
    c = (size - 1) / 2
    for y in range(size):
        for x in range(size):
            # CSS conic-gradient: angles run clockwise from the top, starting at 200 degrees.
            angle = math.degrees(math.atan2(x - c, c - y)) % 360
            px[x, y] = ramp[int(((angle - 200) % 360) * 2) % 720] + (255,)
    glint = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(glint)
    gx, gy, r = size * 0.34, size * 0.30, size * 0.085
    d.ellipse((gx - r, gy - r, gx + r, gy + r), fill=235)
    glint = glint.filter(ImageFilter.GaussianBlur(size * 0.018))
    img = Image.composite(Image.new("RGBA", (size, size), (255, 255, 255, 255)), img, glint)
    mask = Image.new("L", (size, size), 0)
    margin = size * 0.04
    ImageDraw.Draw(mask).ellipse((margin, margin, size - margin, size - margin), fill=255)
    img.putalpha(mask)
    return img


if __name__ == "__main__":
    out = Path(__file__).resolve().parent.parent / "res" / "aether.ico"
    out.parent.mkdir(exist_ok=True)
    big = orb()
    sizes = [256, 128, 64, 48, 40, 32, 24, 20, 16]
    frames = [big.resize((s, s), Image.LANCZOS) for s in sizes]
    frames[0].save(out, format="ICO", sizes=[(s, s) for s in sizes], append_images=frames[1:])
    print("wrote", out)
