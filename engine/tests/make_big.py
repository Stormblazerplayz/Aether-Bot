"""A synthetic mixture-of-experts model bigger than the RAM of a 16 GB PC, for timing only.

Random weights, so the words are nonsense; the point is the size on disk and the bytes a token
reads. Usage: python make_big.py OUT.gguf [layers] [experts] [expert_ff]
"""
import sys

import numpy as np

import gguf
from make_tiny import build_vocab, CORPUS

out = sys.argv[1]
L = int(sys.argv[2]) if len(sys.argv) > 2 else 16
NE = int(sys.argv[3]) if len(sys.argv) > 3 else 128
FFE = int(sys.argv[4]) if len(sys.argv) > 4 else 768
E, H, KV, D, NUSED = 2048, 16, 4, 128, 8
tokens, types, merges = build_vocab(CORPUS)
n_vocab = len(tokens)
rng = np.random.default_rng(7)
w = gguf.GGUFWriter(out, "qwen3moe")
w.add_name("big-synthetic-qwen3moe")
w.add_context_length(8192)
w.add_embedding_length(E)
w.add_block_count(L)
w.add_head_count(H)
w.add_head_count_kv(KV)
w.add_layer_norm_rms_eps(1e-6)
w.add_rope_freq_base(1000000.0)
w.add_key_length(D)
w.add_value_length(D)
w.add_rope_dimension_count(D)
w.add_expert_count(NE)
w.add_expert_used_count(NUSED)
w.add_expert_feed_forward_length(FFE)
w.add_feed_forward_length(FFE)
w.add_tokenizer_model("gpt2")
w.add_tokenizer_pre("qwen2")
w.add_token_list(tokens)
w.add_token_types(types)
w.add_token_merges(merges)
w.add_eos_token_id(n_vocab - 1)
w.add_bos_token_id(n_vocab - 3)
w.add_add_bos_token(False)
def t(name, *shape, scale=0.02):
    w.add_tensor(name, (rng.standard_normal(shape, dtype=np.float32) * scale).astype(np.float16))
def norm(name, n):
    w.add_tensor(name, np.ones(n, dtype=np.float32))
t("token_embd.weight", n_vocab, E)
norm("output_norm.weight", E)
t("output.weight", n_vocab, E)
for i in range(L):
    p = f"blk.{i}."
    norm(p + "attn_norm.weight", E); norm(p + "ffn_norm.weight", E)
    t(p + "attn_q.weight", H * D, E); t(p + "attn_k.weight", KV * D, E)
    t(p + "attn_v.weight", KV * D, E); t(p + "attn_output.weight", E, H * D)
    norm(p + "attn_q_norm.weight", D); norm(p + "attn_k_norm.weight", D)
    w.add_tensor(p + "ffn_gate_inp.weight", (rng.standard_normal((NE, E), dtype=np.float32) * 0.5).astype(np.float32))
    t(p + "ffn_gate_exps.weight", NE, FFE, E)
    t(p + "ffn_up_exps.weight", NE, FFE, E)
    t(p + "ffn_down_exps.weight", NE, E, FFE)
w.write_header_to_file(); w.write_kv_data_to_file(); w.write_tensors_to_file(); w.close()
print("wrote", out)
