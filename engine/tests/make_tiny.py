"""Writes small random-weight GGUF models, so the engine can be checked against llama.cpp
without downloading anything. The weights are random, so the text they make is nonsense; what
matters is that Tide and llama.cpp compute the same numbers from the same file.

  python make_tiny.py OUTDIR            writes tiny-<arch>.gguf (F16) for every architecture
"""
import json
import sys

import numpy as np

import gguf

BYTE_CHARS = None


def byte_table():
    """GPT-2's byte -> printable character table."""
    bs = list(range(33, 127)) + list(range(161, 173)) + list(range(174, 256))
    cs = bs[:]
    n = 0
    for b in range(256):
        if b not in bs:
            bs.append(b)
            cs.append(256 + n)
            n += 1
    return {b: chr(c) for b, c in zip(bs, cs)}


def build_vocab(corpus):
    """Byte-level tokens, merges learned by real BPE training on the corpus, and ChatML specials.

    The merge list has to be a real BPE order (each merge chosen as the most frequent pair at
    its step), otherwise two correct implementations can disagree about which pair goes first.
    """
    from collections import Counter

    table = byte_table()
    tokens = [table[b] for b in range(256)]
    words = Counter()
    for text in corpus:
        for w in text.split(" "):
            words[tuple(table[b] for b in ((" " + w) if w else "").encode())] += 1
    merges = []
    for _ in range(400):
        pairs = Counter()
        for w, c in words.items():
            for a, b in zip(w, w[1:]):
                pairs[(a, b)] += c
        if not pairs:
            break
        (a, b), n = max(pairs.items(), key=lambda kv: (kv[1], kv[0]))
        if n < 2:
            break
        merges.append(f"{a} {b}")
        tokens.append(a + b)
        new = Counter()
        for w, c in words.items():
            out, i = [], 0
            while i < len(w):
                if i + 1 < len(w) and w[i] == a and w[i + 1] == b:
                    out.append(a + b)
                    i += 2
                else:
                    out.append(w[i])
                    i += 1
            new[tuple(out)] += c
        words = new
    types = [1] * len(tokens)
    specials = ["<|endoftext|>", "<|im_start|>", "<|im_end|>"]
    for s in specials:
        tokens.append(s)
        types.append(3)
    return tokens, types, merges


CORPUS = [
    "the king and the queen in the garden. Hello world, it is a tion of 12 things.",
    "naïve café 日本語 😀 emoji, x=3+4*(5-2); print(\"hi\")",
    "It's we're they'll I'd don't leading spaces and newlines tabs 6789 ing er in of to",
] * 3 + [
" the", " and", "ing", " of", " to", " hello", " world", "er", " in", "Hello", ".\n", "tion", " a", " is", "12"]


def make(path, arch, dtype, seed=0):
    rng = np.random.default_rng(seed)
    tokens, types, merges = build_vocab(CORPUS)
    n_vocab = len(tokens)
    E, L, H, KV, D = 256, 2, 4, 2, 64
    FF, NEXP, NUSED, FFE = 512, 8, 2, 256
    moe = "moe" in arch
    w = gguf.GGUFWriter(path, arch)
    w.add_name(f"tiny-{arch}")
    w.add_context_length(4096)
    w.add_embedding_length(E)
    w.add_block_count(L)
    w.add_head_count(H)
    w.add_head_count_kv(KV)
    w.add_layer_norm_rms_eps(1e-6)
    w.add_rope_freq_base(10000.0)
    w.add_file_type(1)
    if arch != "llama":
        w.add_key_length(D)
        w.add_value_length(D)
    w.add_rope_dimension_count(D)
    if moe:
        w.add_expert_count(NEXP)
        w.add_expert_used_count(NUSED)
        w.add_expert_feed_forward_length(FFE)
        if arch == "qwen2moe":
            w.add_expert_shared_feed_forward_length(FFE)
        w.add_feed_forward_length(FF)
    else:
        w.add_feed_forward_length(FF)
    w.add_tokenizer_model("gpt2")
    w.add_tokenizer_pre("qwen2" if arch != "llama" else "llama-bpe")
    w.add_token_list(tokens)
    w.add_token_types(types)
    w.add_token_merges(merges)
    w.add_eos_token_id(n_vocab - 1)
    w.add_bos_token_id(n_vocab - 3)
    w.add_add_bos_token(False)

    def t(name, *shape, scale=0.08, dt=None):
        a = (rng.standard_normal(shape) * scale).astype(np.float32)
        w.add_tensor(name, a.astype(dt or dtype))

    def norm(name, n):
        w.add_tensor(name, (1.0 + 0.1 * rng.standard_normal(n)).astype(np.float32))

    t("token_embd.weight", n_vocab, E, scale=0.3)
    norm("output_norm.weight", E)
    t("output.weight", n_vocab, E)
    for i in range(L):
        p = f"blk.{i}."
        norm(p + "attn_norm.weight", E)
        norm(p + "ffn_norm.weight", E)
        t(p + "attn_q.weight", H * D, E)
        t(p + "attn_k.weight", KV * D, E)
        t(p + "attn_v.weight", KV * D, E)
        t(p + "attn_output.weight", E, H * D)
        if arch in ("qwen3", "qwen3moe"):
            norm(p + "attn_q_norm.weight", D)
            norm(p + "attn_k_norm.weight", D)
        if arch in ("qwen2", "qwen2moe"):
            for nm, n in (("q", H * D), ("k", KV * D), ("v", KV * D)):
                w.add_tensor(p + f"attn_{nm}.bias", (0.05 * rng.standard_normal(n)).astype(np.float32))
        if moe:
            t(p + "ffn_gate_inp.weight", NEXP, E, scale=0.5, dt=np.float32)
            t(p + "ffn_gate_exps.weight", NEXP, FFE, E)
            t(p + "ffn_up_exps.weight", NEXP, FFE, E)
            t(p + "ffn_down_exps.weight", NEXP, E, FFE)
            if arch == "qwen2moe":
                t(p + "ffn_gate_inp_shexp.weight", E, scale=0.5, dt=np.float32)
                t(p + "ffn_gate_shexp.weight", FFE, E)
                t(p + "ffn_up_shexp.weight", FFE, E)
                t(p + "ffn_down_shexp.weight", E, FFE)
        else:
            t(p + "ffn_gate.weight", FF, E)
            t(p + "ffn_up.weight", FF, E)
            t(p + "ffn_down.weight", E, FF)
    w.write_header_to_file()
    w.write_kv_data_to_file()
    w.write_tensors_to_file()
    w.close()


if __name__ == "__main__":
    out = sys.argv[1]
    for arch in ("llama", "qwen2", "qwen3", "qwen2moe", "qwen3moe"):
        make(f"{out}/tiny-{arch}.gguf", arch, np.float16)
        print("wrote", arch)
