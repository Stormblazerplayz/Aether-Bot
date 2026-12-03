"""Draws res/aether.ico: a glowing aurora "A" with an orb in it, on a night-sky tile.

The same mark is drawn by hand as an SVG in web/index.html (the logo at the top of the rail), with the
same shapes and colours; if you change one, change the other.

    python3 tools/make_icon.py            writes res/aether.ico
    python3 tools/make_icon.py --png DIR  also writes DIR/aether-<size>.png for every size

Needs Pillow (pip install pillow). The big sizes carry the whole picture (glow, gloss, a sparkle); the
small ones (32 pixels and under) are drawn simpler and bolder so they stay clear in a taskbar.
"""
import argparse
import math
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

MASTER = 1024
SS = 3  # shapes are drawn three times bigger and shrunk, so their edges are smooth

# The colours of the app's "aurora night" look.
AQUA = (63, 240, 200)
BLUE = (79, 140, 255)
VIOLET = (192, 123, 255)
INK_TOP = (58, 40, 150)
INK_MID = (22, 15, 66)
INK_END = (6, 5, 22)


# ---- small drawing helpers (Pillow only)
def lerp(a, b, k):
    return tuple(round(a[i] + (b[i] - a[i]) * k) for i in range(len(a)))


def colour_at(stops, t):
    t = min(1.0, max(0.0, t))
    for (a, ca), (b, cb) in zip(stops, stops[1:]):
        if a <= t <= b:
            return lerp(ca, cb, 0 if b == a else (t - a) / (b - a))
    return stops[-1][1]


def gradient(size, stops, p0, p1):
    """A straight colour ramp from point p0 to point p1 (before p0 and after p1 the end colours go on)."""
    n = 2048
    ramp = Image.new("RGBA", (n, 1))
    for i in range(n):
        t = (i - 512) / 1023.0  # the ramp covers t = 0..1 in the middle half of the strip
        c = colour_at(stops, t)
        ramp.putpixel((i, 0), c + (255,) if len(c) == 3 else c)
    dx, dy = p1[0] - p0[0], p1[1] - p0[1]
    length2 = dx * dx + dy * dy
    scale = 1023.0 / length2
    a, b, c = dx * scale, dy * scale, 512 - (p0[0] * dx + p0[1] * dy) * scale
    return ramp.transform((size, size), Image.AFFINE, (a, b, c + 0.5, 0, 0, 0.5), resample=Image.BILINEAR)


def new_mask(size):
    return Image.new("L", (size * SS, size * SS), 0)


def shrink(mask, size):
    return mask.resize((size, size), Image.LANCZOS)


def squircle_points(cx, cy, half, n=5.0, steps=720, scale=1.0):
    pts = []
    for i in range(steps):
        t = 2 * math.pi * i / steps
        c, s = math.cos(t), math.sin(t)
        x = math.copysign(abs(c) ** (2 / n), c)
        y = math.copysign(abs(s) ** (2 / n), s)
        pts.append(((cx + x * half) * scale, (cy + y * half) * scale))
    return pts


def squircle_mask(size, cx, cy, half):
    m = new_mask(size)
    ImageDraw.Draw(m).polygon(squircle_points(cx, cy, half, scale=SS), fill=255)
    return shrink(m, size)


def thick_line_mask(size, points, width):
    """A line through points with round ends and round corners."""
    m = new_mask(size)
    d = ImageDraw.Draw(m)
    pts = [(x * SS, y * SS) for x, y in points]
    d.line(pts, fill=255, width=round(width * SS))
    r = width * SS / 2
    for x, y in pts:
        d.ellipse((x - r, y - r, x + r, y + r), fill=255)
    return shrink(m, size)


def circle_mask(size, cx, cy, r):
    m = new_mask(size)
    ImageDraw.Draw(m).ellipse(((cx - r) * SS, (cy - r) * SS, (cx + r) * SS, (cy + r) * SS), fill=255)
    return shrink(m, size)


def star_mask(size, cx, cy, r):
    """A four-pointed sparkle: long points, sides curved in (an astroid)."""
    m = new_mask(size)
    pts = []
    for i in range(200):
        t = 2 * math.pi * i / 200
        c, s = math.cos(t), math.sin(t)
        pts.append(((cx + c ** 3 * r) * SS, (cy + s ** 3 * r) * SS))
    ImageDraw.Draw(m).polygon(pts, fill=255)
    return shrink(m, size)


def shifted(mask, dx, dy):
    out = Image.new("L", mask.size, 0)
    out.paste(mask, (round(dx), round(dy)))
    return out


def fill(size, colour, mask, opacity=1.0):
    layer = Image.new("RGBA", (size, size), colour if len(colour) == 4 else colour + (255,))
    alpha = mask.point(lambda v: round(v * opacity))
    if len(colour) == 4:
        alpha = ImageChops.multiply(alpha, Image.new("L", (size, size), colour[3]))
    layer.putalpha(alpha)
    return layer


def paint(base, layer):
    return Image.alpha_composite(base, layer)


def glow(size, mask, colour, radius, opacity):
    blurred = mask.filter(ImageFilter.GaussianBlur(radius))
    return fill(size, colour, blurred, opacity)


def with_mask(image, mask):
    out = image.copy()
    out.putalpha(ImageChops.multiply(out.getchannel("A"), mask))
    return out


# ---- the picture
class Mark:
    """The geometry of the icon on a 1024 grid. detail=False is the simple version for tiny sizes."""

    def __init__(self, detail):
        self.detail = detail
        self.tile_half = 458
        self.cx = 512
        self.cy = 512
        if detail:
            self.apex = (512, 226)
            self.feet = ((300, 790), (724, 790))
            self.stroke = 142
            self.orb = (512, 672, 86)
        else:
            self.apex = (512, 214)
            self.feet = ((282, 800), (742, 800))
            self.stroke = 172
            self.orb = (512, 688, 92)

    def leg_points(self):
        return [self.feet[0], self.apex, self.feet[1]]


def draw(size, detail):
    m = Mark(detail)
    S = MASTER
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # the tile, with a soft shadow under it
    tile = squircle_mask(S, m.cx, m.cy, m.tile_half)
    if detail:
        shadow = shifted(tile, 0, 16).filter(ImageFilter.GaussianBlur(16))
        img = paint(img, fill(S, (0, 0, 8), shadow, 0.5))
    base = gradient(S, [(0, INK_TOP), (0.45, INK_MID), (1, INK_END)], (190, 90), (860, 980))
    img = paint(img, with_mask(base, tile))

    if detail:
        # aurora light inside the tile: teal low on the left, violet high on the right
        light = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        d = ImageDraw.Draw(light)
        d.ellipse((-60, 560, 560, 1180), fill=AQUA + (150,))
        d.ellipse((520, -170, 1180, 450), fill=VIOLET + (130,))
        d.ellipse((330, 330, 760, 760), fill=BLUE + (46,))
        light = light.filter(ImageFilter.GaussianBlur(120))
        img = paint(img, with_mask(light, tile))
        # a lit edge along the top of the tile and a dark one along the bottom (glass)
        lit = ImageChops.subtract(tile, shifted(tile, 0, 7))
        rim = gradient(S, [(0, (255, 255, 255, 120)), (0.4, (255, 255, 255, 18)), (1, (255, 255, 255, 0))], (300, 60), (620, 400))
        img = paint(img, with_mask(rim, lit))
        dark = ImageChops.subtract(tile, shifted(tile, 0, -10))
        img = paint(img, fill(S, (0, 0, 20), dark, 0.45))
    else:
        edge = ImageChops.subtract(tile, shifted(tile, 0, 14))
        img = paint(img, fill(S, (255, 255, 255), edge, 0.28))

    # the "A"
    a_mask = thick_line_mask(S, m.leg_points(), m.stroke)
    if detail:
        # a glow behind it, and its own shadow
        img = paint(img, glow(S, a_mask, AQUA, 46, 0.55))
        img = paint(img, fill(S, (0, 0, 14), shifted(a_mask, 0, 22).filter(ImageFilter.GaussianBlur(20)), 0.5))
    fill_a = gradient(S, [(0, AQUA), (0.5, BLUE), (1, VIOLET)], (300, 820), (730, 220))
    img = paint(img, with_mask(fill_a, a_mask))
    if detail:
        # gloss: light from above, a little shade below, and a bright line along the upper edges
        top = gradient(S, [(0, (255, 255, 255, 120)), (1, (255, 255, 255, 0))], (0, 200), (0, 560))
        img = paint(img, with_mask(top, a_mask))
        shade = gradient(S, [(0, (0, 10, 40, 0)), (1, (0, 10, 40, 110))], (0, 520), (0, 840))
        img = paint(img, with_mask(shade, a_mask))
        edge = ImageChops.subtract(a_mask, shifted(a_mask, 0, 9))
        img = paint(img, fill(S, (255, 255, 255), edge, 0.55))

    # the orb inside it
    ox, oy, r = m.orb
    orb_mask = circle_mask(S, ox, oy, r)
    if detail:
        img = paint(img, glow(S, orb_mask, AQUA, 34, 0.7))
    orb_fill = gradient(S, [(0, (255, 255, 255)), (0.28, AQUA), (0.75, BLUE), (1, (60, 70, 190))], (ox - r * 0.5, oy - r * 0.8), (ox + r * 0.6, oy + r))
    img = paint(img, with_mask(orb_fill, orb_mask))
    if detail:
        spot = circle_mask(S, ox - r * 0.34, oy - r * 0.4, r * 0.26).filter(ImageFilter.GaussianBlur(5))
        img = paint(img, fill(S, (255, 255, 255), spot, 0.95))
        under = ImageChops.subtract(orb_mask, shifted(orb_mask, 0, -12))
        img = paint(img, fill(S, (10, 20, 80), under, 0.35))

        # a sparkle, high on the right
        spark = star_mask(S, 790, 262, 70)
        img = paint(img, glow(S, spark, (255, 255, 255), 22, 0.8))
        img = paint(img, fill(S, (255, 255, 255), spark, 1.0))

    if size == S:
        return img
    return img.resize((size, size), Image.LANCZOS)


SIZES = [256, 128, 64, 48, 40, 32, 24, 20, 16]


def frames():
    full = draw(MASTER, True)
    simple = draw(MASTER, False)
    out = {}
    for s in SIZES:
        source = full if s >= 40 else simple
        out[s] = source.resize((s, s), Image.LANCZOS)
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--png", metavar="DIR", help="also save every size as a PNG here")
    args = parser.parse_args()
    out = Path(__file__).resolve().parent.parent / "res" / "aether.ico"
    out.parent.mkdir(exist_ok=True)
    made = frames()
    first = made[SIZES[0]]
    first.save(out, format="ICO", sizes=[(s, s) for s in SIZES], append_images=[made[s] for s in SIZES[1:]])
    print("wrote", out)
    if args.png:
        folder = Path(args.png)
        folder.mkdir(parents=True, exist_ok=True)
        for s, image in made.items():
            image.save(folder / ("aether-%d.png" % s))
        draw(MASTER, True).save(folder / "aether-1024.png")
        print("wrote the PNGs to", folder)


if __name__ == "__main__":
    main()
