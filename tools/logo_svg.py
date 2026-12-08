"""The picture of the app icon as numbers, and as SVG. No Pillow needed.

The icon is a chunky clay letter "A" standing on a bright tile, in the same 2.5D style as the bot faces: the front
is lit from the top left, a wall of shaded slices runs back to the lower right, and a soft shadow falls beyond it.

  tools/make_icon.py   draws it as pictures (res/aether.ico) from these numbers
  this file            writes it as SVG: the logo at the top of the rail in web/index.html

    python3 tools/logo_svg.py          prints the SVG
    python3 tools/logo_svg.py --write  puts it into web/index.html in place of the old one

tests/test_api.py checks that the logo in web/index.html is exactly what this file writes, so the page and the
exe can never drift apart.
"""
import argparse
import re
from pathlib import Path

GRID = 1024

# The tile the letter stands on.
TILE = {"x": 54, "y": 54, "size": 916, "radius": 230}
TILE_STOPS = [(0.0, (70, 214, 214)), (0.5, (82, 128, 255)), (1.0, (132, 84, 244))]  # aqua, blue, violet
TILE_FROM = (170, 80)
TILE_TO = (870, 990)

# The letter: its two legs and its bar are strokes of one width with round ends. "detail" is the picture for 40
# pixels and up; "simple" is bolder, for the small sizes (a taskbar, a title bar).
LETTER = {
    "detail": {"apex": (512, 252), "feet": (286, 772), "bar_y": 612, "stroke": 122, "slices": 18},
    "simple": {"apex": (512, 238), "feet": (270, 786), "bar_y": 618, "stroke": 160, "slices": 8},
}
# How far the wall runs back: the sideways and downward steps of the whole depth, in grid units.
DEPTH = {"detail": (60, 70), "simple": (46, 54)}

# Colours (red, green, blue).
FRONT_LIGHT = (255, 255, 255)
FRONT_SHADE = (222, 229, 255)
WALL_NEAR = (116, 130, 238)
WALL_FAR = (44, 46, 148)
SHADOW = (14, 10, 70)
RIM_SHADE = (88, 100, 226)


def mix(a, b, k):
    return tuple(round(a[i] + (b[i] - a[i]) * k) for i in range(3))


def hex_of(c):
    return "#%02x%02x%02x" % c


def letter_lines(kind):
    """The strokes of the letter as ((x1, y1), (x2, y2)): left leg, right leg, bar. The width is LETTER[kind]["stroke"].

    The front face is moved up and left by half the depth, so the letter and its wall together sit in the middle.
    """
    g = LETTER[kind]
    dx, dy = DEPTH[kind]
    ox, oy = -dx / 2, -dy / 2
    ax, ay = g["apex"]
    fx, fy = g["feet"]
    # the legs: from the left foot up to the apex and down to the right foot
    left = (fx, fy)
    right = (GRID - fx, fy)
    apex = (ax, ay)

    def x_on_leg(y, foot):
        t = (y - ay) / (fy - ay)
        return ax + (foot[0] - ax) * t

    bar_y = g["bar_y"]
    bar = ((x_on_leg(bar_y, left), bar_y), (x_on_leg(bar_y, right), bar_y))

    def moved(p):
        return (p[0] + ox, p[1] + oy)

    return [(moved(left), moved(apex)), (moved(apex), moved(right)), (moved(bar[0]), moved(bar[1]))]


def extent(kind):
    """The box (left, top, right, bottom) that the letter, its round ends and its wall fill together."""
    half = LETTER[kind]["stroke"] / 2
    dx, dy = DEPTH[kind]
    xs, ys = [], []
    for a, b in letter_lines(kind):
        for x, y in (a, b):
            xs.append(x)
            ys.append(y)
    return (min(xs) - half, min(ys) - half, max(xs) + half + dx, max(ys) + half + dy)


def num(v):
    s = ("%.1f" % v).rstrip("0").rstrip(".")
    return s if s else "0"


def letter_path(kind):
    """One SVG path for the legs (a polyline with a round join) and one for the bar."""
    lines = letter_lines(kind)
    left, apex, right = lines[0][0], lines[0][1], lines[1][1]
    legs_d = "M%s %s L%s %s L%s %s" % (num(left[0]), num(left[1]), num(apex[0]), num(apex[1]), num(right[0]), num(right[1]))
    bar = lines[2]
    bar_d = "M%s %s L%s %s" % (num(bar[0][0]), num(bar[0][1]), num(bar[1][0]), num(bar[1][1]))
    return legs_d, bar_d


def svg():
    kind = "detail"
    g = LETTER[kind]
    dx, dy = DEPTH[kind]
    n = g["slices"]
    legs_d, bar_d = letter_path(kind)
    t = TILE
    out = []
    add = out.append
    add('<svg class="logo-mark" viewBox="0 0 %d %d" aria-hidden="true">' % (GRID, GRID))
    add("  <defs>")
    stops = "".join('<stop offset="%s" stop-color="%s"/>' % (num(o), hex_of(c)) for o, c in TILE_STOPS)
    add('    <linearGradient id="lm-tile" gradientUnits="userSpaceOnUse" x1="%d" y1="%d" x2="%d" y2="%d">%s</linearGradient>'
        % (TILE_FROM[0], TILE_FROM[1], TILE_TO[0], TILE_TO[1], stops))
    add('    <linearGradient id="lm-front" gradientUnits="userSpaceOnUse" x1="300" y1="200" x2="720" y2="780">'
        '<stop offset="0" stop-color="%s"/><stop offset="1" stop-color="%s"/></linearGradient>'
        % (hex_of(FRONT_LIGHT), hex_of(FRONT_SHADE)))
    add('    <radialGradient id="lm-light" gradientUnits="userSpaceOnUse" cx="230" cy="130" r="720">'
        '<stop offset="0" stop-color="#fff" stop-opacity="0.22"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>')
    add('    <clipPath id="lm-clip"><rect x="%d" y="%d" width="%d" height="%d" rx="%d"/></clipPath>'
        % (t["x"], t["y"], t["size"], t["size"], t["radius"]))
    add('    <filter id="lm-soft" filterUnits="userSpaceOnUse" x="0" y="0" width="%d" height="%d"><feGaussianBlur stdDeviation="24"/></filter>' % (GRID, GRID))
    # the bevel of the letter's front: a white rim on the top left, a blue-grey one on the bottom right
    add('    <filter id="lm-bevel" filterUnits="userSpaceOnUse" x="0" y="0" width="%d" height="%d" color-interpolation-filters="sRGB">' % (GRID, GRID))
    add('      <feOffset in="SourceAlpha" dx="12" dy="13" result="in"/>')
    add('      <feComposite in="SourceAlpha" in2="in" operator="out" result="lit"/>')
    add('      <feFlood flood-color="#ffffff" flood-opacity="0.95"/><feComposite in2="lit" operator="in" result="litc"/>')
    add('      <feOffset in="SourceAlpha" dx="-11" dy="-12" result="in2"/>')
    add('      <feComposite in="SourceAlpha" in2="in2" operator="out" result="dark"/>')
    add('      <feFlood flood-color="%s" flood-opacity="0.5"/><feComposite in2="dark" operator="in" result="darkc"/>' % hex_of(RIM_SHADE))
    add('      <feGaussianBlur in="SourceAlpha" stdDeviation="22" result="blur"/>')
    add('      <feComposite in="SourceAlpha" in2="blur" operator="out" result="edge"/>')
    add('      <feFlood flood-color="%s" flood-opacity="0.34"/><feComposite in2="edge" operator="in" result="edgec"/>' % hex_of(RIM_SHADE))
    add('      <feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="edgec"/><feMergeNode in="darkc"/><feMergeNode in="litc"/></feMerge>')
    add("    </filter>")
    add('    <path id="lm-a" d="%s %s"/>' % (legs_d, bar_d))
    add("  </defs>")
    add('  <rect x="%d" y="%d" width="%d" height="%d" rx="%d" fill="url(#lm-tile)"/>'
        % (t["x"], t["y"], t["size"], t["size"], t["radius"]))
    add('  <rect x="%d" y="%d" width="%d" height="%d" rx="%d" fill="url(#lm-light)"/>'
        % (t["x"], t["y"], t["size"], t["size"], t["radius"]))
    add('  <g clip-path="url(#lm-clip)" fill="none" stroke-linecap="round" stroke-linejoin="round">')
    # the shadow, the wall from the far end to the near one, then the front
    add('    <use href="#lm-a" transform="translate(%s %s)" stroke="%s" stroke-opacity="0.42" stroke-width="%d" filter="url(#lm-soft)"/>'
        % (num(dx * 1.25), num(dy * 1.3 + 8), hex_of(SHADOW), g["stroke"]))
    for i in range(n, 0, -1):
        k = i / n
        add('    <use href="#lm-a" transform="translate(%s %s)" stroke="%s" stroke-width="%d"/>'
            % (num(dx * k), num(dy * k), hex_of(mix(WALL_NEAR, WALL_FAR, k)), g["stroke"]))
    add('    <g filter="url(#lm-bevel)"><use href="#lm-a" stroke="url(#lm-front)" stroke-width="%d"/></g>' % g["stroke"])
    add("  </g>")
    add("</svg>")
    return "\n".join(out)


def page_with_logo(text):
    """The page text (web/index.html) with its logo replaced by svg(), indented the way the page is.

    Returns None if the page has no logo."""
    found = re.search(r'^( *)(<svg class="logo-mark".*?</svg>)', text, re.S | re.M)
    if not found:
        return None
    indent = found.group(1)
    block = "\n".join((indent + line if i else line) for i, line in enumerate(svg().split("\n")))
    return text[:found.start(2)] + block + text[found.end(2):]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--write", action="store_true", help="replace the logo in web/index.html")
    args = parser.parse_args()
    if not args.write:
        print(svg())
        return
    page = Path(__file__).resolve().parent.parent / "web" / "index.html"
    updated = page_with_logo(page.read_text(encoding="utf-8"))
    if updated is None:
        raise SystemExit("web/index.html has no logo to replace")
    page.write_text(updated, encoding="utf-8")
    print("wrote the logo into", page)


if __name__ == "__main__":
    main()
