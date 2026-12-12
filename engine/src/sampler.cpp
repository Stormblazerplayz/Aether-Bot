#include "sampler.h"

#include <algorithm>
#include <cmath>
#include <unordered_set>

namespace tide {

Sampler::Sampler(const SampleParams& p) : p_(p), state_(p.seed ? p.seed : 0x9E3779B97F4A7C15ull) {}

double Sampler::uniform() {
    // splitmix64
    uint64_t z = (state_ += 0x9E3779B97F4A7C15ull);
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBull;
    z ^= z >> 31;
    return static_cast<double>(z >> 11) * (1.0 / 9007199254740992.0);
}

int Sampler::sample(const std::vector<float>& logits, const std::vector<int>& history) {
    const int n = static_cast<int>(logits.size());
    if (n == 0) return -1;
    std::vector<float> l(logits);
    if (p_.repeat_penalty != 1.0f && p_.repeat_last > 0) {
        std::unordered_set<int> seen;
        int from = std::max(0, static_cast<int>(history.size()) - p_.repeat_last);
        for (size_t i = static_cast<size_t>(from); i < history.size(); i++) seen.insert(history[i]);
        for (int t : seen) {
            if (t < 0 || t >= n) continue;
            l[static_cast<size_t>(t)] = l[static_cast<size_t>(t)] > 0 ? l[static_cast<size_t>(t)] / p_.repeat_penalty
                                                                      : l[static_cast<size_t>(t)] * p_.repeat_penalty;
        }
    }
    if (p_.temperature <= 0.0f) {
        return static_cast<int>(std::max_element(l.begin(), l.end()) - l.begin());
    }
    std::vector<int> idx(static_cast<size_t>(n));
    for (int i = 0; i < n; i++) idx[static_cast<size_t>(i)] = i;
    int k = p_.top_k > 0 ? std::min(p_.top_k, n) : n;
    auto better = [&](int a, int b) { return l[static_cast<size_t>(a)] > l[static_cast<size_t>(b)] || (l[static_cast<size_t>(a)] == l[static_cast<size_t>(b)] && a < b); };
    std::partial_sort(idx.begin(), idx.begin() + k, idx.end(), better);
    idx.resize(static_cast<size_t>(k));
    std::vector<double> pr(idx.size());
    const double mx = l[static_cast<size_t>(idx[0])];
    double sum = 0;
    for (size_t i = 0; i < idx.size(); i++) {
        pr[i] = std::exp((l[static_cast<size_t>(idx[i])] - mx) / p_.temperature);
        sum += pr[i];
    }
    for (double& v : pr) v /= sum;
    size_t keep = pr.size();
    if (p_.min_p > 0) {
        for (size_t i = 1; i < pr.size(); i++) {
            if (pr[i] < p_.min_p * pr[0]) {
                keep = i;
                break;
            }
        }
    }
    if (p_.top_p < 1.0f) {
        double c = 0;
        for (size_t i = 0; i < keep; i++) {
            c += pr[i];
            if (c >= p_.top_p) {
                keep = i + 1;
                break;
            }
        }
    }
    double tot = 0;
    for (size_t i = 0; i < keep; i++) tot += pr[i];
    double r = uniform() * tot;
    for (size_t i = 0; i < keep; i++) {
        r -= pr[i];
        if (r < 0) return idx[i];
    }
    return idx[keep - 1];
}

}  // namespace tide
