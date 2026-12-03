"""Draws res/aether.ico: a chunky 2.5D clay "A" standing on a bright tile.

The picture is the same as the logo at the top of the rail (web/index.html). Its numbers live in
tools/logo_svg.py, which also writes that logo as SVG, so the exe and the page cannot drift apart.

    python3 tools/make_icon.py            writes res/aether.ico
    python3 tools/make_icon.py --png DIR  also writes DIR/aether-<size>.png for every size

Needs Pillow (pip install pillow). The sizes of 40 pixels and up carry the whole picture (a soft shadow, a lit
rim, a wall of shaded slices); the small ones (32 and under) are bolder and plainer so they stay clear in a
taskbar. The output is the same every time it is run.
"""
import argparse
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent))
import logo_svg as spec  # noqa: E402  (the numbers shared with the SVG logo)

MASTER = spec.GRID
SS = 3  # shapes are drawn three times bigger and shrunk, so their edges are smooth


# ---- small drawing helpers (Pillow only)
def colour_at(stops, t):
    t = min(1.0, max(0.0, t))
    for (a, ca), (b, cb) in zip(stops, stops[1:]):
        if a <= t <= b:
            return spec.mix(ca, cb, 0 if b == a else (t - a) / (b - a))
    return stops[-1][1]


def gradient(size, stops, p0, p1):
    """A straight colour ramp from point p0 to point p1 (before p0 and after p1 the end colours go on)."""
    n = 2048
    ramp = Image.new("RGBA", (n, 1))
    for i in range(n):
        t = (i - 512) / 1023.0  # the ramp covers t = 0..1 in the middle half of the strip
        ramp.putpixel((i, 0), colour_at(stops, t) + (255,))
    dx, dy = p1[0] - p0[0], p1[1] - p0[1]
    length2 = dx * dx + dy * dy
    scale = 1023.0 / length2
    a, b, c = dx * scale, dy * scale, 512 - (p0[0] * dx + p0[1] * dy) * scale
    return ramp.transform((size, size), Image.AFFINE, (a, b, c + 0.5, 0, 0, 0.5), resample=Image.BILINEAR)


def new_mask(size):
    return Image.new("L", (size * SS, size * SS), 0)


def shrink(mask, size):
    return mask.resize((size, size), Image.LANCZOS)


def tile_mask(size):
    t = spec.TILE
    m = new_mask(size)
    box = ((t["x"]) * SS, (t["y"]) * SS, (t["x"] + t["size"]) * SS - 1, (t["y"] + t["size"]) * SS - 1)
    ImageDraw.Draw(m).rounded_rectangle(box, radius=t["radius"] * SS, fill=255)
    return shrink(m, size)


def letter_mask(size, kind):
    """The letter: its legs and bar are lines of one width with round ends and a round corner at the top."""
    width = spec.LETTER[kind]["stroke"]
    lines = spec.letter_lines(kind)
    m = new_mask(size)
    d = ImageDraw.Draw(m)
    r = width * SS / 2
    left, apex, right = lines[0][0], lines[0][1], lines[1][1]
    legs = [(x * SS, y * SS) for x, y in (left, apex, right)]
    d.line(legs, fill=255, width=round(width * SS))
    bar = [(x * SS, y * SS) for x, y in lines[2]]
    d.line(bar, fill=255, width=round(width * SS))
    for x, y in legs + bar:
        d.ellipse((x - r, y - r, x + r, y + r), fill=255)
    return shrink(m, size)


def ellipse_mask(size, box):
    m = new_mask(size)
    ImageDraw.Draw(m).ellipse(tuple(v * SS for v in box), fill=255)
    return shrink(m, size)


def shifted(mask, dx, dy):
    out = Image.new("L", mask.size, 0)
    out.paste(mask, (round(dx), round(dy)))
    return out


def fill(size, colour, mask, opacity=1.0):
    layer = Image.new("RGBA", (size, size), tuple(colour) + (255,))
    layer.putalpha(mask.point(lambda v: round(v * opacity)))
    return layer


def paint(base, layer):
    return Image.alpha_composite(base, layer)


def with_mask(image, mask):
    out = image.copy()
    out.putalpha(ImageChops.multiply(out.getchannel("A"), mask))
    return out


# ---- the picture
def draw(kind):
    """The whole icon at 1024 x 1024. kind is "detail" (40 pixels and up) or "simple" (the small sizes)."""
    S = MASTER
    detail = kind == "detail"
    letter = spec.LETTER[kind]
    dx, dy = spec.DEPTH[kind]
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # the tile, with a soft shadow under it
    tile = tile_mask(S)
    if detail:
        shadow = shifted(tile, 0, 18).filter(ImageFilter.GaussianBlur(18))
        img = paint(img, fill(S, (0, 0, 24), shadow, 0.45))
    base = gradient(S, spec.TILE_STOPS, spec.TILE_FROM, spec.TILE_TO)
    img = paint(img, with_mask(base, tile))
    if detail:
        # light from the top left
        light = Image.new("L", (S, S), 0)
        light.paste(ellipse_mask(S, (-420, -470, 880, 830)).filter(ImageFilter.GaussianBlur(120)))
        img = paint(img, with_mask(fill(S, (255, 255, 255), light, 0.30), tile))
        # a lit edge along the top of the tile and a dark one along the bottom
        img = paint(img, fill(S, (255, 255, 255), ImageChops.subtract(tile, shifted(tile, 0, 8)), 0.42))
        img = paint(img, fill(S, (0, 0, 40), ImageChops.subtract(tile, shifted(tile, 0, -14)), 0.2))
    else:
        img = paint(img, fill(S, (255, 255, 255), ImageChops.subtract(tile, shifted(tile, 0, 14)), 0.3))

    # the letter, on its own layer so the tile can clip it
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    front = letter_mask(S, kind)
    cast = shifted(front, dx * 1.25, dy * 1.3 + 8).filter(ImageFilter.GaussianBlur(24 if detail else 16))
    layer = paint(layer, fill(S, spec.SHADOW, cast, 0.42 if detail else 0.34))
    n = letter["slices"]
    for i in range(n, 0, -1):
        k = i / n
        wall = shifted(front, dx * k, dy * k)
        layer = paint(layer, fill(S, spec.mix(spec.WALL_NEAR, spec.WALL_FAR, k), wall))
    face = gradient(S, [(0, spec.FRONT_LIGHT), (1, spec.FRONT_SHADE)], (300, 200), (720, 780))
    layer = paint(layer, with_mask(face, front))
    # the bevel: a soft shade just inside every edge, a blue-grey rim bottom right and a white rim top left
    scale = 1.0 if detail else 1.3
    if detail:
        soft = ImageChops.multiply(front, ImageChops.invert(front.filter(ImageFilter.GaussianBlur(22))))
        layer = paint(layer, fill(S, spec.RIM_SHADE, soft, 0.34))
    dark = ImageChops.subtract(front, shifted(front, -11 * scale, -12 * scale))
    layer = paint(layer, fill(S, spec.RIM_SHADE, dark, 0.5))
    lit = ImageChops.subtract(front, shifted(front, 12 * scale, 13 * scale))
    layer = paint(layer, fill(S, (255, 255, 255), lit, 0.95))
    img = paint(img, with_mask(layer, tile))
    return img


SIZES = [256, 128, 64, 48, 40, 32, 24, 20, 16]


def frames():
    full = draw("detail")
    simple = draw("simple")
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
        draw("detail").save(folder / "aether-1024.png")
        print("wrote the PNGs to", folder)


if __name__ == "__main__":
    main()
