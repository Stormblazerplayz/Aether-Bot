"""Checks Tide against llama.cpp on the same GGUF file.

For each model: feed the same token ids to both, and compare every position's logits.
Greedy decoding then has to pick the same token. Also compares the tokenizer on test strings.

  python compare_llamacpp.py TIDE_BINARY MODEL.gguf [MODEL.gguf ...]
Needs llama-cpp-python and numpy.
"""
import os
import subprocess
import sys
import tempfile

import numpy as np
from llama_cpp import Llama

TEXTS = [
    "Hello world, the king and the queen in the garden.",
    "  leading spaces\n\nand newlines\t tabs 12345 6789",
    "It's we're they'll I'd don't 'S 'RE",
    "naïve café 日本語 😀 emoji",
    "x=3+4*(5-2); print(\"hi\")  \n",
    "",
]


def tide_logits(tide, model, ids):
    with tempfile.NamedTemporaryFile(suffix=".bin", delete=False) as f:
        out = f.name
    r = subprocess.run([tide, "logits", model, ",".join(map(str, ids)), out, "--threads", "3"],
                       capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit("tide failed: " + r.stderr)
    a = np.fromfile(out, dtype=np.float32)
    os.unlink(out)
    return a.reshape(len(ids), -1)


def main():
    tide = sys.argv[1]
    bad = 0
    for model in sys.argv[2:]:
        llm = Llama(model_path=model, n_ctx=256, logits_all=True, verbose=False, n_threads=3, seed=1)
        # tokenizer
        for text in TEXTS:
            ref = llm.tokenize(text.encode(), add_bos=False, special=False)
            with tempfile.NamedTemporaryFile("wb", suffix=".txt", delete=False) as f:
                f.write(text.encode())
                path = f.name
            r = subprocess.run([tide, "tokenize", model, path], capture_output=True, text=True)
            os.unlink(path)
            mine = [int(x) for x in r.stdout.split()]
            if mine != list(ref):
                bad += 1
                print(f"TOKENS DIFFER on {text!r}\n  llama.cpp {list(ref)}\n  tide      {mine}")
        # logits
        ids = llm.tokenize(TEXTS[0].encode(), add_bos=False, special=False)[:40]
        ids = ids + [5, 77, 130, 200, 31, 9]
        llm.reset()
        llm.eval(ids)
        ref = np.array(llm.scores[: len(ids)], dtype=np.float32)
        mine = tide_logits(tide, model, ids)
        scale = float(np.abs(ref).max())
        err = float(np.abs(ref - mine).max())
        agree = float(np.mean(ref.argmax(1) == mine.argmax(1)))
        # the top token of each position, when llama.cpp's own top-2 are not a near tie
        top2 = np.sort(ref, axis=1)[:, -2:]
        clear = (top2[:, 1] - top2[:, 0]) > 0.05 * scale
        clear_agree = float(np.mean((ref.argmax(1) == mine.argmax(1))[clear])) if clear.any() else 1.0
        print(f"{os.path.basename(model):28s} max|diff| {err:.4f} ({100*err/scale:.2f}% of range)  "
              f"same top token {100*agree:.0f}% (clear cases {100*clear_agree:.0f}%)")
        if err > 0.03 * scale or clear_agree < 1.0:
            bad += 1
            print("  FAIL")
    print("MATCH OK" if not bad else f"{bad} PROBLEMS")
    return 1 if bad else 0


sys.exit(main())
