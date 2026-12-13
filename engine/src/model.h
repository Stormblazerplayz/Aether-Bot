// Tide: a transformer read straight out of a GGUF file.
//
// Families: llama (and Mistral, which is the same shape), qwen2, qwen3, and the
// mixture-of-experts ones, qwen2moe and qwen3moe. A mixture-of-experts model is the one that
// makes a 30-35B model practical from disk: each token uses only a few of its experts, so most
// of the file is not touched for any one token.
#pragma once

#include <atomic>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "gguf.h"
#include "quant.h"
#include "threads.h"
#include "vocab.h"

namespace tide {

struct Hparams {
    std::string arch;
    int64_t n_vocab = 0;
    int64_t n_embd = 0;
    int64_t n_layer = 0;
    int64_t n_head = 0;
    int64_t n_head_kv = 0;
    int64_t head_dim = 0;
    int64_t n_ff = 0;
    int64_t n_expert = 0;
    int64_t n_expert_used = 0;
    int64_t n_ff_exp = 0;
    int64_t n_ctx_train = 0;
    int64_t rope_dim = 0;
    float rope_base = 10000.0f;
    float rms_eps = 1e-6f;
    bool rope_neox = false;
    bool norm_topk = false;  // renormalise the chosen experts' weights to sum to 1
    bool moe() const { return n_expert > 0; }
};

// A matrix in the file: rows of ne[0] packed values. A 3-D tensor holds one matrix per expert.
struct Mat {
    const Tensor* t = nullptr;
    size_t rb = 0;      // bytes per row
    int64_t cols = 0;
    int64_t rows = 0;   // rows per matrix (per expert, for a 3-D tensor)
    explicit operator bool() const { return t != nullptr; }
    const uint8_t* row(int64_t r, int64_t expert = 0) const {
        return t->data + rb * static_cast<size_t>(expert * rows + r);
    }
    size_t matrix_bytes() const { return rb * static_cast<size_t>(rows); }
};

struct Layer {
    std::vector<float> attn_norm, ffn_norm, q_norm, k_norm, bq, bk, bv;  // small: copied to floats
    Mat wq, wk, wv, wo;
    Mat gate, up, down;
    Mat router, gate_exps, up_exps, down_exps;
    Mat shexp_gate_inp, shexp_gate, shexp_up, shexp_down;
};

struct LoadOptions {
    int threads = 0;      // 0: half the cores, at most 4
    int n_ctx = 4096;     // the longest conversation kept in memory, in tokens
    bool prefetch = true; // read chosen experts ahead (off only to measure what it is worth)
    int64_t memory_budget_mb = 0;  // cap on this process's RAM use; 0: no cap (see limit_working_set)
};

// What the last eval did, so the app and the benchmark can say why something was slow.
struct Stats {
    int64_t tokens = 0;
    double seconds = 0;
    int64_t experts_used = 0;     // expert matrices multiplied
    int64_t experts_prefetched = 0;
    int64_t prefetch_hits = 0;    // guessed a layer ahead, and then used
};

class Model {
public:
    Model();
    ~Model();

    bool load(const std::string& path, const LoadOptions& opts, std::string& error);

    const Hparams& hp() const { return hp_; }
    const Vocab& vocab() const { return vocab_; }
    const Gguf& file() const { return gguf_; }
    int n_ctx() const { return n_ctx_; }
    int threads() const { return pool_ ? pool_->size() : 1; }
    size_t weight_bytes() const { return weight_bytes_; }
    size_t pinned_bytes() const { return pinned_bytes_; }  // locked in RAM by the memory budget
    size_t active_bytes_per_token() const { return active_bytes_; }  // weights one token reads

    // The tokens currently in the cache, oldest first.
    const std::vector<int>& cached() const { return cached_; }
    // Drops everything after the first n cached tokens.
    void truncate(size_t n);

    // Runs tokens after what is cached. Returns false if the context is full or cancelled.
    // The logits of the last token are then in logits(). With all_logits, every token's row.
    bool eval(const std::vector<int>& tokens, std::vector<float>* all_logits = nullptr,
              const std::atomic<bool>* cancel = nullptr);
    const std::vector<float>& logits() const { return logits_; }

    Stats& stats() { return stats_; }

private:
    struct Scratch;
    bool forward(const int* tokens, int n, int pos, std::vector<float>* all_logits, const std::atomic<bool>* cancel);
    Mat mat(const std::string& name, bool required, std::string& error, int dims = 2);
    bool vec(const std::string& name, int64_t n, bool required, std::vector<float>& out, std::string& error);

    Gguf gguf_;
    Hparams hp_;
    Vocab vocab_;
    std::vector<Layer> layers_;
    Mat tok_embd_, output_;
    std::vector<float> out_norm_;
    std::vector<float> rope_factors_;  // Llama 3.1's long-context frequency factors, if any
    std::vector<float> rope_inv_;
    std::unique_ptr<ThreadPool> pool_;
    std::unique_ptr<Scratch> s_;
    std::vector<uint16_t> kcache_, vcache_;  // f16, [layer][pos][n_head_kv * head_dim]
    std::vector<int> cached_;
    size_t pinned_bytes_ = 0;
    std::vector<float> logits_;
    int n_ctx_ = 0;
    bool prefetch_ = true;
    size_t weight_bytes_ = 0;
    size_t active_bytes_ = 0;
    Stats stats_;
};

}  // namespace tide
