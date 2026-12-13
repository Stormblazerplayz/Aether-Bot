#include "model.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <atomic>
#include <numeric>

#include "residency.h"

namespace tide {

namespace {

constexpr int kBatch = 64;  // prompt tokens per pass

double now() {
    using namespace std::chrono;
    return duration<double>(steady_clock::now().time_since_epoch()).count();
}

void rmsnorm(const float* x, const float* w, float* y, int64_t n, float eps) {
    double ss = 0;
    for (int64_t i = 0; i < n; i++) ss += static_cast<double>(x[i]) * x[i];
    float scale = 1.0f / std::sqrt(static_cast<float>(ss / static_cast<double>(n)) + eps);
    for (int64_t i = 0; i < n; i++) y[i] = x[i] * scale * w[i];
}

inline float silu(float x) { return x / (1.0f + std::exp(-x)); }

// One matrix (or one expert's matrix) multiplied by some activation vectors.
struct Job {
    const Mat* m;
    int64_t expert = 0;
    std::vector<const QVec*> in;
    std::vector<float*> out;
};

}  // namespace

struct Model::Scratch {
    std::vector<float> x, h, q, k, v, att, o, g, u, act, dn, logits_in;
    std::vector<float> router, ew;  // [n][n_expert], chosen weights [n][k]
    std::vector<int> eid;           // chosen experts [n][k]
    std::vector<float> eg, eu, ed;  // per token and slot: [n][k][n_ff_exp], ... [n][k][n_embd]
    std::vector<QVec> qh, qatt, qact, qe;
    std::vector<int> spec;          // the experts guessed for the next layer
};

Model::Model() = default;
Model::~Model() = default;

Mat Model::mat(const std::string& name, bool required, std::string& error, int dims) {
    Mat m;
    const Tensor* t = gguf_.tensor(name);
    if (!t) {
        if (required && error.empty()) error = "the model file has no " + name;
        return m;
    }
    if (t->n_dims != dims && !(dims == 2 && t->n_dims == 1)) {
        if (error.empty()) error = name + " has an unexpected shape";
        return m;
    }
    if (!can_dot(t->type)) {
        if (error.empty()) error = name + " is stored as " + type_name(t->type) + ", which Tide cannot multiply yet";
        return m;
    }
    m.t = t;
    m.cols = t->ne[0];
    m.rows = t->ne[1];
    m.rb = row_bytes(t->type, t->ne[0]);
    return m;
}

bool Model::vec(const std::string& name, int64_t n, bool required, std::vector<float>& out, std::string& error) {
    const Tensor* t = gguf_.tensor(name);
    if (!t) {
        if (required && error.empty()) error = "the model file has no " + name;
        return !required;
    }
    if (t->ne[0] * t->rows() != n) {
        if (error.empty()) error = name + " has " + std::to_string(t->ne[0] * t->rows()) + " values, not " + std::to_string(n);
        return false;
    }
    out.resize(static_cast<size_t>(n));
    dequantize_row(t->type, t->data, out.data(), n);
    return true;
}

bool Model::load(const std::string& path, const LoadOptions& opts, std::string& error) {
    if (!gguf_.open(path, error)) return false;
    Hparams& h = hp_;
    h.arch = gguf_.get_str("general.architecture");
    const std::string& a = h.arch;
    if (a != "llama" && a != "qwen2" && a != "qwen3" && a != "qwen2moe" && a != "qwen3moe") {
        error = a.empty() ? "the model file does not say what kind of model it is"
                          : "Tide does not run " + a + " models yet (it runs llama, qwen2, qwen3, qwen2moe and qwen3moe)";
        return false;
    }
    h.n_embd = gguf_.get_int(a + ".embedding_length", 0);
    h.n_layer = gguf_.get_int(a + ".block_count", 0);
    h.n_head = gguf_.get_int(a + ".attention.head_count", 0);
    h.n_head_kv = gguf_.get_int(a + ".attention.head_count_kv", h.n_head);
    h.n_ff = gguf_.get_int(a + ".feed_forward_length", 0);
    h.n_ctx_train = gguf_.get_int(a + ".context_length", 4096);
    h.rms_eps = static_cast<float>(gguf_.get_float(a + ".attention.layer_norm_rms_epsilon", 1e-6));
    h.rope_base = static_cast<float>(gguf_.get_float(a + ".rope.freq_base", 10000.0));
    h.n_expert = gguf_.get_int(a + ".expert_count", 0);
    h.n_expert_used = gguf_.get_int(a + ".expert_used_count", 0);
    if (h.n_embd <= 0 || h.n_layer <= 0 || h.n_head <= 0 || h.n_head_kv <= 0 || h.n_head % h.n_head_kv != 0) {
        error = "the model file's size settings are missing or inconsistent";
        return false;
    }
    h.head_dim = gguf_.get_int(a + ".attention.key_length", h.n_embd / h.n_head);
    h.rope_dim = gguf_.get_int(a + ".rope.dimension_count", h.head_dim);
    if (h.head_dim <= 0 || h.head_dim % 2 != 0 || h.rope_dim <= 0 || h.rope_dim > h.head_dim || h.rope_dim % 2 != 0) {
        error = "the model file's attention settings are inconsistent";
        return false;
    }
    h.rope_neox = a != "llama";
    h.norm_topk = gguf_.get_int(a + ".expert_weights_norm", a == "qwen3moe" ? 1 : 0) != 0;
    if ((a == "qwen2moe" || a == "qwen3moe") != (h.n_expert > 0) || (h.moe() && (h.n_expert_used <= 0 || h.n_expert_used > h.n_expert))) {
        error = "the model file's expert settings are inconsistent";
        return false;
    }
    if (!vocab_.load(gguf_, error)) return false;

    tok_embd_ = mat("token_embd.weight", true, error);
    if (!error.empty()) return false;
    h.n_vocab = tok_embd_.rows;
    if (tok_embd_.cols != h.n_embd) {
        error = "token_embd.weight does not match the model width";
        return false;
    }
    if (h.n_vocab < vocab_.size()) {
        error = "the model has fewer token rows than its vocabulary has tokens";
        return false;
    }
    vec("output_norm.weight", h.n_embd, true, out_norm_, error);
    output_ = mat("output.weight", false, error);
    if (!output_) output_ = tok_embd_;  // tied embeddings
    if (gguf_.tensor("rope_freqs.weight")) vec("rope_freqs.weight", h.rope_dim / 2, true, rope_factors_, error);
    if (!error.empty()) return false;

    const int64_t E = h.n_embd, QD = h.n_head * h.head_dim, KD = h.n_head_kv * h.head_dim;
    layers_.resize(static_cast<size_t>(h.n_layer));
    for (int64_t i = 0; i < h.n_layer; i++) {
        Layer& L = layers_[static_cast<size_t>(i)];
        const std::string p = "blk." + std::to_string(i) + ".";
        vec(p + "attn_norm.weight", E, true, L.attn_norm, error);
        vec(p + "ffn_norm.weight", E, true, L.ffn_norm, error);
        vec(p + "attn_q_norm.weight", h.head_dim, a == "qwen3" || a == "qwen3moe", L.q_norm, error);
        vec(p + "attn_k_norm.weight", h.head_dim, a == "qwen3" || a == "qwen3moe", L.k_norm, error);
        vec(p + "attn_q.bias", QD, false, L.bq, error);
        vec(p + "attn_k.bias", KD, false, L.bk, error);
        vec(p + "attn_v.bias", KD, false, L.bv, error);
        L.wq = mat(p + "attn_q.weight", true, error);
        L.wk = mat(p + "attn_k.weight", true, error);
        L.wv = mat(p + "attn_v.weight", true, error);
        L.wo = mat(p + "attn_output.weight", true, error);
        if (h.moe()) {
            L.router = mat(p + "ffn_gate_inp.weight", true, error);
            L.gate_exps = mat(p + "ffn_gate_exps.weight", true, error, 3);
            L.up_exps = mat(p + "ffn_up_exps.weight", true, error, 3);
            L.down_exps = mat(p + "ffn_down_exps.weight", true, error, 3);
            L.shexp_gate_inp = mat(p + "ffn_gate_inp_shexp.weight", false, error);
            L.shexp_gate = mat(p + "ffn_gate_shexp.weight", false, error);
            L.shexp_up = mat(p + "ffn_up_shexp.weight", false, error);
            L.shexp_down = mat(p + "ffn_down_shexp.weight", false, error);
        } else {
            L.gate = mat(p + "ffn_gate.weight", true, error);
            L.up = mat(p + "ffn_up.weight", true, error);
            L.down = mat(p + "ffn_down.weight", true, error);
        }
        if (!error.empty()) return false;
        bool ok = L.wq.cols == E && L.wq.rows == QD && L.wk.cols == E && L.wk.rows == KD && L.wv.cols == E &&
                  L.wv.rows == KD && L.wo.cols == QD && L.wo.rows == E;
        if (h.moe()) {
            if (h.n_ff_exp == 0) h.n_ff_exp = L.gate_exps.rows;
            ok = ok && L.router.cols == E && L.router.rows == h.n_expert && L.gate_exps.cols == E &&
                 L.gate_exps.rows == h.n_ff_exp && L.gate_exps.t->ne[2] == h.n_expert && L.up_exps.cols == E &&
                 L.up_exps.rows == h.n_ff_exp && L.up_exps.t->ne[2] == h.n_expert && L.down_exps.cols == h.n_ff_exp &&
                 L.down_exps.rows == E && L.down_exps.t->ne[2] == h.n_expert;
            if (L.shexp_up) {
                ok = ok && L.shexp_gate && L.shexp_down && L.shexp_gate.cols == E && L.shexp_up.cols == E &&
                     L.shexp_gate.rows == L.shexp_up.rows && L.shexp_down.cols == L.shexp_up.rows && L.shexp_down.rows == E;
            }
        } else {
            if (h.n_ff == 0) h.n_ff = L.gate.rows;
            ok = ok && L.gate.cols == E && L.up.cols == E && L.gate.rows == L.up.rows && L.down.cols == L.up.rows &&
                 L.down.rows == E;
        }
        if (!ok) {
            error = "layer " + std::to_string(i) + " has matrices of the wrong size";
            return false;
        }
    }
    if (output_.cols != E) {
        error = "output.weight does not match the model width";
        return false;
    }

    // How many bytes of weights there are, and how many one token reads.
    for (const Tensor& t : gguf_.tensors()) weight_bytes_ += t.bytes;
    active_bytes_ = output_.matrix_bytes() + tok_embd_.rb;
    for (const Layer& L : layers_) {
        active_bytes_ += L.wq.matrix_bytes() + L.wk.matrix_bytes() + L.wv.matrix_bytes() + L.wo.matrix_bytes();
        if (h.moe()) {
            active_bytes_ += L.router.matrix_bytes() +
                             static_cast<size_t>(h.n_expert_used) *
                                 (L.gate_exps.matrix_bytes() + L.up_exps.matrix_bytes() + L.down_exps.matrix_bytes());
            if (L.shexp_up) active_bytes_ += L.shexp_gate.matrix_bytes() + L.shexp_up.matrix_bytes() + L.shexp_down.matrix_bytes();
        } else {
            active_bytes_ += L.gate.matrix_bytes() + L.up.matrix_bytes() + L.down.matrix_bytes();
        }
    }

    rope_inv_.resize(static_cast<size_t>(h.rope_dim / 2));
    for (int64_t i = 0; i < h.rope_dim / 2; i++) {
        float f = std::pow(h.rope_base, -2.0f * static_cast<float>(i) / static_cast<float>(h.rope_dim));
        if (!rope_factors_.empty()) f /= rope_factors_[static_cast<size_t>(i)];
        rope_inv_[static_cast<size_t>(i)] = f;
    }

    int threads = opts.threads;
    // Half the cores, at most 4: on an 8-core PC with other apps running, 8 workers spin against
    // each other and decode ran about 5x slower than with 4 (measured 2.3 vs 12-13 tokens/s).
    if (threads <= 0) threads = std::min(4, std::max(1, static_cast<int>(std::thread::hardware_concurrency()) / 2));
    pool_ = std::make_unique<ThreadPool>(threads);
    prefetch_ = opts.prefetch;
    n_ctx_ = std::max(16, std::min(opts.n_ctx, static_cast<int>(std::min<int64_t>(h.n_ctx_train, 1 << 20))));
    if (opts.memory_budget_mb > 0) {
        // Pin everything that is not an expert (attention, norms, the router, the output and the
        // embeddings): every token reads them, and the experts stream from the file as before.
        std::vector<std::pair<const void*, size_t>> pins;
        for (const Tensor& t : gguf_.tensors()) {
            if (t.name.find("_exps.") == std::string::npos) pins.emplace_back(t.data, t.bytes);
        }
        pinned_bytes_ = limit_working_set(static_cast<uint64_t>(opts.memory_budget_mb) << 20, pins);
    }
    kcache_.assign(static_cast<size_t>(h.n_layer) * static_cast<size_t>(n_ctx_) * static_cast<size_t>(KD), 0);
    vcache_.assign(kcache_.size(), 0);
    s_ = std::make_unique<Scratch>();
    return true;
}

void Model::truncate(size_t n) {
    if (n < cached_.size()) cached_.resize(n);
}

bool Model::eval(const std::vector<int>& tokens, std::vector<float>* all_logits, const std::atomic<bool>* cancel) {
    if (tokens.empty()) return true;
    if (cached_.size() + tokens.size() > static_cast<size_t>(n_ctx_)) return false;
    for (int t : tokens) {
        if (t < 0 || t >= hp_.n_vocab) return false;
    }
    if (all_logits) all_logits->clear();
    double t0 = now();
    size_t done = 0;
    while (done < tokens.size()) {
        int n = static_cast<int>(std::min<size_t>(kBatch, tokens.size() - done));
        int pos = static_cast<int>(cached_.size());
        if (!forward(tokens.data() + done, n, pos, all_logits, cancel)) return false;
        cached_.insert(cached_.end(), tokens.begin() + static_cast<long>(done), tokens.begin() + static_cast<long>(done + n));
        done += static_cast<size_t>(n);
    }
    stats_.tokens += static_cast<int64_t>(tokens.size());
    stats_.seconds += now() - t0;
    return true;
}

// ---- TIDE_PROFILE=1: where a token's time goes. Off unless the variable is set; costs one branch.
using ProfClock = std::chrono::steady_clock;
const bool g_prof_on = std::getenv("TIDE_PROFILE") != nullptr;
std::atomic<long long> g_prof_type[64];      // summed over threads, per GType
std::atomic<long long> g_prof_run_wall{0};   // main thread time inside the parallel matmuls
std::atomic<long long> g_prof_fwd_wall{0};   // main thread time inside forward()
std::atomic<long long> g_prof_fwd_calls{0};
std::atomic<long long> g_prof_prefetch{0};    // time inside prefetch() calls (main thread)
std::atomic<long long> g_prof_guess{0};       // next-layer expert guess: router dots and prefetch
struct ProfScope {
    std::atomic<long long>& acc;
    ProfClock::time_point t0;
    explicit ProfScope(std::atomic<long long>& a) : acc(a), t0(g_prof_on ? ProfClock::now() : ProfClock::time_point{}) {}
    ~ProfScope() {
        if (g_prof_on) acc += std::chrono::duration_cast<std::chrono::nanoseconds>(ProfClock::now() - t0).count();
    }
};
struct ProfReport {
    ~ProfReport() {
        if (!g_prof_on || g_prof_fwd_calls == 0) return;
        const double calls = static_cast<double>(g_prof_fwd_calls.load());
        std::fprintf(stderr, "[profile] forward calls %lld, forward wall %.1f ms per call, parallel matmul wall %.1f ms per call\n",
                     g_prof_fwd_calls.load(), g_prof_fwd_wall / 1e6 / calls, g_prof_run_wall / 1e6 / calls);
        std::fprintf(stderr, "[profile] serial parts per call: prefetch %.1f ms, next-layer guess %.1f ms (includes prefetch), other main-thread work %.1f ms\n",
                     g_prof_prefetch / 1e6 / calls, g_prof_guess / 1e6 / calls,
                     (g_prof_fwd_wall - g_prof_run_wall - g_prof_guess) / 1e6 / calls);
        long long total = 0;
        for (int i = 0; i < 64; i++) total += g_prof_type[i];
        for (int i = 0; i < 64; i++) {
            long long ns = g_prof_type[i];
            if (ns <= 0) continue;
            std::fprintf(stderr, "[profile]   %-6s %8.1f ms per call (summed over threads) %5.1f%%\n",
                         type_name(static_cast<GType>(i)), ns / 1e6 / calls, 100.0 * ns / static_cast<double>(total));
        }
    }
} g_prof_report;

bool Model::forward(const int* tokens, int n, int pos, std::vector<float>* all_logits, const std::atomic<bool>* cancel) {
    ProfScope fwd_scope(g_prof_fwd_wall);
    if (g_prof_on) g_prof_fwd_calls++;
    const Hparams& h = hp_;
    Scratch& s = *s_;
    const int64_t E = h.n_embd, D = h.head_dim, H = h.n_head, KV = h.n_head_kv, QD = H * D, KD = KV * D;
    const int64_t K = h.n_expert_used, FE = h.n_ff_exp, FF = h.n_ff;
    const size_t un = static_cast<size_t>(n);
    s.x.resize(un * E);
    s.h.resize(un * E);
    s.q.resize(un * QD);
    s.k.resize(un * KD);
    s.v.resize(un * KD);
    s.att.resize(un * QD);
    s.o.resize(un * E);
    s.qh.resize(un);
    s.qatt.resize(un);
    if (h.moe()) {
        s.router.resize(un * h.n_expert);
        s.ew.resize(un * K);
        s.eid.resize(un * K);
        s.eg.resize(un * K * FE);
        s.eu.resize(un * K * FE);
        s.ed.resize(un * K * E);
        s.qe.resize(un * K);
    }
    int64_t ffw = h.moe() ? (layers_[0].shexp_up ? layers_[0].shexp_up.rows : 0) : FF;
    if (ffw > 0) {
        s.g.resize(un * ffw);
        s.u.resize(un * ffw);
        s.act.resize(un * ffw);
        s.dn.resize(un * E);
        s.qact.resize(un);
    }

    s.spec.clear();
    for (int t = 0; t < n; t++) {
        dequantize_row(tok_embd_.t->type, tok_embd_.row(tokens[t]), s.x.data() + t * E, E);
    }

    auto run = [&](std::vector<Job>& jobs) {
        std::vector<int64_t> start(jobs.size() + 1, 0);
        for (size_t j = 0; j < jobs.size(); j++) start[j + 1] = start[j] + jobs[j].m->rows;
        const int64_t total = start.back();
        const int64_t grain = std::max<int64_t>(1, std::min<int64_t>(32, total / (pool_->size() * 8)));
        std::function<void(int64_t, int64_t)> fn = [&](int64_t b, int64_t e) {
            size_t j = static_cast<size_t>(std::upper_bound(start.begin(), start.end(), b) - start.begin()) - 1;
            for (int64_t r = b; r < e; r++) {
                while (r >= start[j + 1]) j++;
                const Job& job = jobs[j];
                const int64_t local = r - start[j];
                const uint8_t* w = job.m->row(local, job.expert);
                const GType ty = job.m->t->type;
                const ProfClock::time_point t0 = g_prof_on ? ProfClock::now() : ProfClock::time_point{};
                for (size_t a = 0; a < job.in.size(); a++) job.out[a][local] = vec_dot(ty, w, *job.in[a]);
                if (g_prof_on)
                    g_prof_type[static_cast<int>(ty)] += std::chrono::duration_cast<std::chrono::nanoseconds>(ProfClock::now() - t0).count();
            }
        };
        ProfScope run_scope(g_prof_run_wall);
        pool_->run(total, grain, fn);
    };
    auto rope = [&](float* v, int p) {
        const int64_t half = h.rope_dim / 2;
        for (int64_t i = 0; i < half; i++) {
            float ang = static_cast<float>(p) * rope_inv_[static_cast<size_t>(i)];
            float c = std::cos(ang), sn = std::sin(ang);
            int64_t a = h.rope_neox ? i : 2 * i, b = h.rope_neox ? i + half : 2 * i + 1;
            float x0 = v[a], x1 = v[b];
            v[a] = x0 * c - x1 * sn;
            v[b] = x0 * sn + x1 * c;
        }
    };
    auto expert_bytes = [&](const Layer& L, int e, auto&& fn) {
        fn(L.gate_exps.row(0, e), L.gate_exps.matrix_bytes());
        fn(L.up_exps.row(0, e), L.up_exps.matrix_bytes());
        fn(L.down_exps.row(0, e), L.down_exps.matrix_bytes());
    };
    // Router scores for one token: softmax, the top K, and (for qwen3moe) renormalised.
    auto route = [&](const float* logits, int* ids, float* w) {
        std::vector<float> p(logits, logits + h.n_expert);
        float mx = *std::max_element(p.begin(), p.end());
        double sum = 0;
        for (float& v : p) {
            v = std::exp(v - mx);
            sum += v;
        }
        for (float& v : p) v = static_cast<float>(v / sum);
        std::vector<int> order(static_cast<size_t>(h.n_expert));
        std::iota(order.begin(), order.end(), 0);
        std::partial_sort(order.begin(), order.begin() + K, order.end(),
                          [&](int a, int b) { return p[a] > p[b] || (p[a] == p[b] && a < b); });
        float tot = 0;
        for (int64_t k = 0; k < K; k++) {
            ids[k] = order[static_cast<size_t>(k)];
            w[k] = p[static_cast<size_t>(ids[k])];
            tot += w[k];
        }
        if (h.norm_topk && tot > 0) {
            for (int64_t k = 0; k < K; k++) w[k] /= tot;
        }
    };

    for (int64_t li = 0; li < h.n_layer; li++) {
        if (cancel && cancel->load()) return false;
        const Layer& L = layers_[static_cast<size_t>(li)];
        // ---- attention
        for (int t = 0; t < n; t++) {
            rmsnorm(s.x.data() + t * E, L.attn_norm.data(), s.h.data() + t * E, E, h.rms_eps);
            s.qh[static_cast<size_t>(t)].set(s.h.data() + t * E, E);
        }
        {
            std::vector<Job> jobs(3);
            jobs[0].m = &L.wq;
            jobs[1].m = &L.wk;
            jobs[2].m = &L.wv;
            for (int t = 0; t < n; t++) {
                for (Job& j : jobs) j.in.push_back(&s.qh[static_cast<size_t>(t)]);
                jobs[0].out.push_back(s.q.data() + t * QD);
                jobs[1].out.push_back(s.k.data() + t * KD);
                jobs[2].out.push_back(s.v.data() + t * KD);
            }
            run(jobs);
        }
        for (int t = 0; t < n; t++) {
            float* q = s.q.data() + t * QD;
            float* k = s.k.data() + t * KD;
            float* v = s.v.data() + t * KD;
            if (!L.bq.empty()) for (int64_t i = 0; i < QD; i++) q[i] += L.bq[static_cast<size_t>(i)];
            if (!L.bk.empty()) for (int64_t i = 0; i < KD; i++) k[i] += L.bk[static_cast<size_t>(i)];
            if (!L.bv.empty()) for (int64_t i = 0; i < KD; i++) v[i] += L.bv[static_cast<size_t>(i)];
            for (int64_t hh = 0; hh < H; hh++) {
                if (!L.q_norm.empty()) rmsnorm(q + hh * D, L.q_norm.data(), q + hh * D, D, h.rms_eps);
                rope(q + hh * D, pos + t);
            }
            for (int64_t hh = 0; hh < KV; hh++) {
                if (!L.k_norm.empty()) rmsnorm(k + hh * D, L.k_norm.data(), k + hh * D, D, h.rms_eps);
                rope(k + hh * D, pos + t);
            }
            size_t at = (static_cast<size_t>(li) * static_cast<size_t>(n_ctx_) + static_cast<size_t>(pos + t)) * static_cast<size_t>(KD);
            to_f16(k, kcache_.data() + at, KD);
            to_f16(v, vcache_.data() + at, KD);
        }
        {
            const float scale = 1.0f / std::sqrt(static_cast<float>(D));
            const size_t base = static_cast<size_t>(li) * static_cast<size_t>(n_ctx_) * static_cast<size_t>(KD);
            std::function<void(int64_t, int64_t)> fn = [&](int64_t b, int64_t e) {
                std::vector<float> sc;
                for (int64_t job = b; job < e; job++) {
                    const int t = static_cast<int>(job / H);
                    const int64_t hh = job % H, kvh = hh / (H / KV);
                    const int len = pos + t + 1;
                    const float* q = s.q.data() + t * QD + hh * D;
                    sc.resize(static_cast<size_t>(len));
                    float mx = -1e30f;
                    for (int j = 0; j < len; j++) {
                        sc[static_cast<size_t>(j)] = scale * dot_f16(kcache_.data() + base + static_cast<size_t>(j) * KD + kvh * D, q, D);
                        mx = std::max(mx, sc[static_cast<size_t>(j)]);
                    }
                    double sum = 0;
                    for (float& v : sc) {
                        v = std::exp(v - mx);
                        sum += v;
                    }
                    float* out = s.att.data() + t * QD + hh * D;
                    std::fill(out, out + D, 0.0f);
                    const float inv = static_cast<float>(1.0 / sum);
                    for (int j = 0; j < len; j++) {
                        axpy_f16(sc[static_cast<size_t>(j)] * inv, vcache_.data() + base + static_cast<size_t>(j) * KD + kvh * D, out, D);
                    }
                }
            };
            pool_->run(n * H, 1, fn);
        }
        {
            std::vector<Job> jobs(1);
            jobs[0].m = &L.wo;
            for (int t = 0; t < n; t++) {
                s.qatt[static_cast<size_t>(t)].set(s.att.data() + t * QD, QD);
                jobs[0].in.push_back(&s.qatt[static_cast<size_t>(t)]);
                jobs[0].out.push_back(s.o.data() + t * E);
            }
            run(jobs);
        }
        for (size_t i = 0; i < un * E; i++) s.x[i] += s.o[i];

        // ---- feed-forward
        for (int t = 0; t < n; t++) {
            rmsnorm(s.x.data() + t * E, L.ffn_norm.data(), s.h.data() + t * E, E, h.rms_eps);
            s.qh[static_cast<size_t>(t)].set(s.h.data() + t * E, E);
        }
        auto dense = [&](const Mat& gate, const Mat& up, const Mat& down, int64_t width) {
            std::vector<Job> jobs(2);
            jobs[0].m = &gate;
            jobs[1].m = &up;
            for (int t = 0; t < n; t++) {
                jobs[0].in.push_back(&s.qh[static_cast<size_t>(t)]);
                jobs[1].in.push_back(&s.qh[static_cast<size_t>(t)]);
                jobs[0].out.push_back(s.g.data() + t * width);
                jobs[1].out.push_back(s.u.data() + t * width);
            }
            run(jobs);
            for (size_t i = 0; i < un * static_cast<size_t>(width); i++) s.act[i] = silu(s.g[i]) * s.u[i];
            std::vector<Job> dj(1);
            dj[0].m = &down;
            for (int t = 0; t < n; t++) {
                s.qact[static_cast<size_t>(t)].set(s.act.data() + t * width, width);
                dj[0].in.push_back(&s.qact[static_cast<size_t>(t)]);
                dj[0].out.push_back(s.dn.data() + t * E);
            }
            run(dj);
        };
        if (!h.moe()) {
            dense(L.gate, L.up, L.down, FF);
            for (size_t i = 0; i < un * E; i++) s.x[i] += s.dn[i];
            continue;
        }

        // Route every token, then read all the chosen experts ahead in one go.
        {
            std::vector<Job> jobs(1);
            jobs[0].m = &L.router;
            for (int t = 0; t < n; t++) {
                jobs[0].in.push_back(&s.qh[static_cast<size_t>(t)]);
                jobs[0].out.push_back(s.router.data() + t * h.n_expert);
            }
            run(jobs);
        }
        std::vector<char> used(static_cast<size_t>(h.n_expert), 0);
        for (int t = 0; t < n; t++) {
            route(s.router.data() + t * h.n_expert, s.eid.data() + t * K, s.ew.data() + t * K);
            for (int64_t k = 0; k < K; k++) used[static_cast<size_t>(s.eid[static_cast<size_t>(t * K + k)])] = 1;
        }
        for (int e = 0; e < h.n_expert; e++) {
            if (!used[static_cast<size_t>(e)]) continue;
            stats_.experts_used++;
            if (std::find(s.spec.begin(), s.spec.end(), e) != s.spec.end()) stats_.prefetch_hits++;
            if (prefetch_) expert_bytes(L, e, [](const uint8_t* p, size_t b) { ProfScope ps(g_prof_prefetch); prefetch(p, b); });
        }
        {
            std::vector<Job> jobs;
            for (int e = 0; e < h.n_expert; e++) {
                if (!used[static_cast<size_t>(e)]) continue;
                Job g, u;
                g.m = &L.gate_exps;
                u.m = &L.up_exps;
                g.expert = u.expert = e;
                for (int t = 0; t < n; t++) {
                    for (int64_t k = 0; k < K; k++) {
                        if (s.eid[static_cast<size_t>(t * K + k)] != e) continue;
                        g.in.push_back(&s.qh[static_cast<size_t>(t)]);
                        u.in.push_back(&s.qh[static_cast<size_t>(t)]);
                        g.out.push_back(s.eg.data() + (t * K + k) * FE);
                        u.out.push_back(s.eu.data() + (t * K + k) * FE);
                    }
                }
                jobs.push_back(std::move(g));
                jobs.push_back(std::move(u));
            }
            run(jobs);
        }
        for (size_t i = 0; i < un * static_cast<size_t>(K * FE); i++) s.eg[i] = silu(s.eg[i]) * s.eu[i];
        {
            std::vector<Job> jobs;
            for (int e = 0; e < h.n_expert; e++) {
                if (!used[static_cast<size_t>(e)]) continue;
                Job d;
                d.m = &L.down_exps;
                d.expert = e;
                for (int t = 0; t < n; t++) {
                    for (int64_t k = 0; k < K; k++) {
                        size_t slot = static_cast<size_t>(t * K + k);
                        if (s.eid[slot] != e) continue;
                        s.qe[slot].set(s.eg.data() + slot * FE, FE);
                        d.in.push_back(&s.qe[slot]);
                        d.out.push_back(s.ed.data() + slot * E);
                    }
                }
                jobs.push_back(std::move(d));
            }
            run(jobs);
        }
        for (int t = 0; t < n; t++) {
            float* x = s.x.data() + t * E;
            for (int64_t k = 0; k < K; k++) {
                const float w = s.ew[static_cast<size_t>(t * K + k)];
                const float* d = s.ed.data() + (t * K + k) * E;
                for (int64_t i = 0; i < E; i++) x[i] += w * d[i];
            }
        }
        if (L.shexp_up) {  // qwen2moe: one shared expert, gated by its own sigmoid
            dense(L.shexp_gate, L.shexp_up, L.shexp_down, L.shexp_up.rows);
            for (int t = 0; t < n; t++) {
                float gate = 1.0f;
                if (L.shexp_gate_inp) {
                    gate = vec_dot(L.shexp_gate_inp.t->type, L.shexp_gate_inp.row(0), s.qh[static_cast<size_t>(t)]);
                    gate = 1.0f / (1.0f + std::exp(-gate));
                }
                for (int64_t i = 0; i < E; i++) s.x[static_cast<size_t>(t * E + i)] += gate * s.dn[static_cast<size_t>(t * E + i)];
            }
        }

        // Guess the next layer's experts from where the residual is now, and start reading them
        // while that layer's attention runs. The residual changes little in one attention step.
        s.spec.clear();
        if (prefetch_ && li + 1 < h.n_layer && n == 1) {
            ProfScope guess_scope(g_prof_guess);
            const Layer& N = layers_[static_cast<size_t>(li + 1)];
            std::vector<float> hn(static_cast<size_t>(E)), logits(static_cast<size_t>(h.n_expert));
            rmsnorm(s.x.data(), N.ffn_norm.data(), hn.data(), E, h.rms_eps);
            QVec qn;
            qn.set(hn.data(), E);
            for (int64_t e = 0; e < h.n_expert; e++) logits[static_cast<size_t>(e)] = vec_dot(N.router.t->type, N.router.row(e), qn);
            std::vector<int> ids(static_cast<size_t>(K));
            std::vector<float> w(static_cast<size_t>(K));
            route(logits.data(), ids.data(), w.data());
            for (int e : ids) {
                s.spec.push_back(e);
                stats_.experts_prefetched++;
                expert_bytes(N, e, [](const uint8_t* p, size_t b) { ProfScope ps(g_prof_prefetch); prefetch(p, b); });
            }
        }
    }

    // ---- logits: the last token only, unless every row was asked for
    const int first = all_logits ? 0 : n - 1;
    const int rows = n - first;
    s.logits_in.resize(static_cast<size_t>(rows) * E);
    std::vector<QVec> qo(static_cast<size_t>(rows));
    std::vector<float> out(static_cast<size_t>(rows) * static_cast<size_t>(h.n_vocab));
    std::vector<Job> jobs(1);
    jobs[0].m = &output_;
    for (int r = 0; r < rows; r++) {
        rmsnorm(s.x.data() + (first + r) * E, out_norm_.data(), s.logits_in.data() + r * E, E, h.rms_eps);
        qo[static_cast<size_t>(r)].set(s.logits_in.data() + r * E, E);
        jobs[0].in.push_back(&qo[static_cast<size_t>(r)]);
        jobs[0].out.push_back(out.data() + static_cast<size_t>(r) * static_cast<size_t>(h.n_vocab));
    }
    run(jobs);
    logits_.assign(out.end() - h.n_vocab, out.end());
    if (all_logits) all_logits->insert(all_logits->end(), out.begin(), out.end());
    return true;
}

}  // namespace tide
