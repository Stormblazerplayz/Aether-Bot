// tide: the engine on the command line. Runs a model, times it, and dumps what the tests compare.
//
//   tide info MODEL
//   tide run MODEL "prompt" [-n 128] [--chat] [--temp 0.7] [--seed 1]
//   tide bench MODEL [-p 64] [-n 32]
//   tide tokenize MODEL FILE [--special]          token ids of a text file, one line
//   tide logits MODEL IDS OUT                     every position's logits (f32) for ids "1,2,3"
//
// Every command takes --threads N, --ctx N and --no-prefetch.
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "chat.h"
#include "model.h"
#include "residency.h"
#include "sampler.h"

using namespace tide;

namespace {

double now() {
    using namespace std::chrono;
    return duration<double>(steady_clock::now().time_since_epoch()).count();
}

struct Args {
    std::vector<std::string> pos;
    int n = -1, p = 64, threads = 0, ctx = 4096;
    int64_t budget_mb = 0;
    float temp = 0.7f;
    uint64_t seed = 1;
    bool chat = false, special = false, prefetch = true;
};

bool parse(int argc, char** argv, Args& a) {
    for (int i = 1; i < argc; i++) {
        std::string s = argv[i];
        auto next = [&]() -> const char* { return i + 1 < argc ? argv[++i] : nullptr; };
        const char* v = nullptr;
        if (s == "-n" && (v = next())) a.n = std::atoi(v);
        else if (s == "-p" && (v = next())) a.p = std::atoi(v);
        else if (s == "--threads" && (v = next())) a.threads = std::atoi(v);
        else if (s == "--ctx" && (v = next())) a.ctx = std::atoi(v);
        else if (s == "--memory-budget-mb" && (v = next())) a.budget_mb = std::atoll(v);
        else if (s == "--temp" && (v = next())) a.temp = static_cast<float>(std::atof(v));
        else if (s == "--seed" && (v = next())) a.seed = std::strtoull(v, nullptr, 10);
        else if (s == "--chat") a.chat = true;
        else if (s == "--special") a.special = true;
        else if (s == "--no-prefetch") a.prefetch = false;
        else if (!s.empty() && s[0] == '-') {
            std::fprintf(stderr, "unknown option %s\n", s.c_str());
            return false;
        } else a.pos.push_back(s);
    }
    return a.pos.size() >= 2;
}

bool load(Model& m, const Args& a) {
    LoadOptions o;
    o.threads = a.threads;
    o.n_ctx = a.ctx;
    o.prefetch = a.prefetch;
    o.memory_budget_mb = a.budget_mb;
    std::string err;
    double t0 = now();
    if (!m.load(a.pos[1], o, err)) {
        std::fprintf(stderr, "tide: %s\n", err.c_str());
        return false;
    }
    const Hparams& h = m.hp();
    std::fprintf(stderr, "[tide] %s: %lld layers, width %lld, %lld heads (%lld kv), vocab %lld", h.arch.c_str(),
                 (long long)h.n_layer, (long long)h.n_embd, (long long)h.n_head, (long long)h.n_head_kv, (long long)h.n_vocab);
    if (h.moe()) std::fprintf(stderr, ", %lld experts (%lld used)", (long long)h.n_expert, (long long)h.n_expert_used);
    std::fprintf(stderr, "\n[tide] weights %.2f GB, %.2f GB read per token, %d threads, %s, opened in %.2f s\n",
                 m.weight_bytes() / 1e9, m.active_bytes_per_token() / 1e9, m.threads(), simd_enabled() ? "AVX2" : "plain C++",
                 now() - t0);
    if (m.pinned_bytes() > 0) std::fprintf(stderr, "[tide] memory budget %lld MB: %.0f MB of the weights locked in RAM\n", (long long)o.memory_budget_mb, m.pinned_bytes() / 1e6);
    return true;
}

std::vector<int> prompt_tokens(const Model& m, const std::string& text, bool chat) {
    if (chat) {
        ChatOptions co;
        if (!detect_format(m.vocab(), co.format)) co.format = ChatFormat::ChatML;
        co.no_think = m.hp().arch == "qwen3" || m.hp().arch == "qwen3moe";
        return m.vocab().tokenize(render_chat({{"user", text}}, co), true);
    }
    std::vector<int> t;
    if (m.vocab().add_bos() && m.vocab().bos() >= 0) t.push_back(m.vocab().bos());
    std::vector<int> rest = m.vocab().tokenize(text, false);
    t.insert(t.end(), rest.begin(), rest.end());
    return t;
}

}  // namespace

int main(int argc, char** argv) {
    Args a;
    if (!parse(argc, argv, a)) {
        std::fprintf(stderr, "usage: tide info|run|bench|tokenize|logits MODEL ...\n");
        return 2;
    }
    const std::string& cmd = a.pos[0];
    Model m;
    if (cmd == "tokenize") {
        if (a.pos.size() < 3 || !load(m, a)) return 1;
        std::ifstream f(a.pos[2], std::ios::binary);
        std::stringstream ss;
        ss << f.rdbuf();
        std::vector<int> ids = m.vocab().tokenize(ss.str(), a.special);
        for (size_t i = 0; i < ids.size(); i++) std::printf(i ? " %d" : "%d", ids[i]);
        std::printf("\n");
        return 0;
    }
    if (!load(m, a)) return 1;
    if (cmd == "info") return 0;
    if (cmd == "logits") {
        if (a.pos.size() < 4) return 2;
        std::vector<int> ids;
        std::stringstream ss(a.pos[2]);
        std::string item;
        while (std::getline(ss, item, ',')) ids.push_back(std::atoi(item.c_str()));
        std::vector<float> all;
        if (!m.eval(ids, &all)) {
            std::fprintf(stderr, "tide: eval failed\n");
            return 1;
        }
        std::ofstream out(a.pos[3], std::ios::binary);
        out.write(reinterpret_cast<const char*>(all.data()), static_cast<std::streamsize>(all.size() * 4));
        return 0;
    }
    if (cmd == "run") {
        if (a.pos.size() < 3) return 2;
        std::vector<int> toks = prompt_tokens(m, a.pos[2], a.chat);
        SampleParams sp;
        sp.temperature = a.temp;
        sp.seed = a.seed;
        Sampler smp(sp);
        double t0 = now();
        if (!m.eval(toks)) return 1;
        double t1 = now();
        int n = a.n < 0 ? 128 : a.n, made = 0;
        std::vector<int> hist = toks;
        for (; made < n; made++) {
            int id = smp.sample(m.logits(), hist);
            if (m.vocab().is_end(id)) break;
            std::string piece = m.vocab().piece(id);
            std::fwrite(piece.data(), 1, piece.size(), stdout);
            std::fflush(stdout);
            hist.push_back(id);
            if (!m.eval({id})) break;
        }
        double t2 = now();
        std::fprintf(stderr, "\n[tide] prompt %zu tokens %.2f tok/s, made %d tokens %.2f tok/s\n", toks.size(),
                     toks.size() / (t1 - t0), made, made / (t2 - t1));
        return 0;
    }
    if (cmd == "bench") {
        std::vector<int> toks;
        const int nv = m.hp().n_vocab;
        for (int i = 0; i < a.p; i++) toks.push_back(static_cast<int>((1000 + static_cast<int64_t>(i) * 7919) % nv));
        double t0 = now();
        if (!m.eval(toks)) return 1;
        double t1 = now();
        Stats before = m.stats();
        int n = a.n < 0 ? 32 : a.n;
        int id = toks.back();
        for (int i = 0; i < n; i++) {
            if (!m.eval({id})) return 1;
            id = static_cast<int>(std::max_element(m.logits().begin(), m.logits().end()) - m.logits().begin());
        }
        double t2 = now();
        Stats& st = m.stats();
        long long used = st.experts_used - before.experts_used;
        std::printf("prompt %d tokens: %.2f tok/s\ngenerate %d tokens: %.2f tok/s (%.1f ms each)\n", a.p, a.p / (t1 - t0),
                    n, n / (t2 - t1), 1000.0 * (t2 - t1) / n);
        if (m.hp().moe()) {
            std::printf("experts: %lld used while generating, next-layer guess right %.1f%%\n", used,
                        used ? 100.0 * (st.prefetch_hits) / static_cast<double>(st.experts_used) : 0.0);
        }
        double res = resident_fraction(m.file().file().data(), m.file().file().size());
        if (res >= 0) std::printf("model in RAM: %.1f%%\n", 100 * res);
        return 0;
    }
    std::fprintf(stderr, "unknown command %s\n", cmd.c_str());
    return 2;
}
