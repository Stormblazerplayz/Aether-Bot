// Tide: choosing the next token from the model's scores.
#pragma once

#include <cstdint>
#include <vector>

namespace tide {

struct SampleParams {
    float temperature = 0.7f;  // 0: always the most likely token
    int top_k = 20;
    float top_p = 0.8f;
    float min_p = 0.0f;
    float repeat_penalty = 1.05f;
    int repeat_last = 64;
    uint64_t seed = 0;
};

// The same seed, scores and history give the same token on every PC: the random numbers come
// from Tide's own generator, not from a standard library distribution.
class Sampler {
public:
    explicit Sampler(const SampleParams& p);
    int sample(const std::vector<float>& logits, const std::vector<int>& history);
    double uniform();  // [0, 1)

private:
    SampleParams p_;
    uint64_t state_;
};

}  // namespace tide
