# Turns the captured frames (/tmp/frames/<state>-NNN.png, from capture_frames.js) into the labelled GIFs.
# Needs Pillow. Run: python3 make_gifs.py  (writes orb-<state>.gif next to this file)
import glob, os
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
META = {"rest": 84, "typing": 82, "thinking": 121, "replying": 114, "working": 84, "error": 87, "afk": 77, "vibing": 95, "brief": 80}  # ms per frame
NAMES = {"rest": "Resting", "typing": "You are typing", "thinking": "Thinking", "replying": "Answering",
         "working": "Working on a long job", "error": "Something went wrong", "afk": "Away (AFK)", "vibing": "Listening to music", "brief": "Morning brief"}
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 20)
for st, avg in META.items():
    frames = []
    for f in sorted(glob.glob(f"/tmp/frames/{st}-*.png")):
        im = Image.open(f).convert("RGB").resize((320, 304))
        w, h = im.size
        c = Image.new("RGB", (w, h + 36), (6, 20, 28))
        c.paste(im, (0, 0))
        d = ImageDraw.Draw(c)
        tw = d.textlength(NAMES[st], font=font)
        d.text(((w - tw) / 2, h + 6), NAMES[st], fill=(220, 240, 238), font=font)
        frames.append(c.quantize(colors=64, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE))
    frames[0].save(os.path.join(HERE, f"orb-{st}.gif"), save_all=True, append_images=frames[1:], duration=int(round(avg / 10) * 10), loop=0)
