#include "vibe.h"

#include <algorithm>
#include <cmath>

namespace aether {

namespace {
constexpr float kFloorDb = -50.0f;
constexpr float kCeilDb = -6.0f;
constexpr float kRise = 0.6f;   // share of the gap closed on each reading that is louder
constexpr float kFall = 0.12f;  // share of the gap closed on each reading that is quieter
}  // namespace

float block_level(const float* samples, size_t count) {
    if (!samples || count == 0) return 0.0f;
    double sum = 0.0;
    for (size_t i = 0; i < count; ++i) sum += static_cast<double>(samples[i]) * samples[i];
    const double rms = std::sqrt(sum / static_cast<double>(count));
    if (rms <= 1e-9) return 0.0f;
    const float db = static_cast<float>(20.0 * std::log10(rms));
    const float level = (db - kFloorDb) / (kCeilDb - kFloorDb);
    return std::clamp(level, 0.0f, 1.0f);
}

float LevelSmoother::step(float target) {
    target = std::clamp(target, 0.0f, 1.0f);
    const float rate = target > value_ ? kRise : kFall;
    value_ += (target - value_) * rate;
    value_ = std::clamp(value_, 0.0f, 1.0f);
    return value_;
}

}  // namespace aether
