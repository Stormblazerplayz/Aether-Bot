// Tests the sound level the page vibes to. Runs on any system.
#include <cmath>
#include <cstdio>
#include <vector>

#include "vibe.h"

using namespace aether;

static int g_checks = 0;
static int g_failed = 0;

#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

static bool near(float a, float b, float tol) { return std::fabs(a - b) <= tol; }

// A full sine wave of the given peak amplitude, sampled densely enough that its RMS is exact.
static std::vector<float> sine(float amplitude, size_t count) {
    std::vector<float> out(count);
    const double pi = 3.14159265358979323846;
    for (size_t i = 0; i < count; ++i) out[i] = static_cast<float>(amplitude * std::sin(2.0 * pi * static_cast<double>(i) / 100.0));
    return out;
}

int main() {
    // Silence and empty input are 0.
    std::vector<float> zeros(480, 0.0f);
    CHECK(block_level(zeros.data(), zeros.size()) == 0.0f);
    CHECK(block_level(nullptr, 0) == 0.0f);

    // Full scale sine: RMS 0.7071 is -3.01 dB, above the -6 dB ceiling, so 1.
    CHECK(block_level(sine(1.0f, 1000).data(), 1000) == 1.0f);

    // Amplitude 0.1: RMS 0.07071 is -23.01 dB, and (-23.01 + 50) / 44 = 0.6134.
    CHECK(near(block_level(sine(0.1f, 1000).data(), 1000), 0.6134f, 0.002f));

    // Amplitude 0.00316: RMS is -50 dB or quieter, so 0.
    CHECK(block_level(sine(0.00316f, 1000).data(), 1000) == 0.0f);

    // Louder is never lower.
    CHECK(block_level(sine(0.3f, 1000).data(), 1000) > block_level(sine(0.1f, 1000).data(), 1000));

    // Smoother: from 0 a reading of 1 closes 60% of the gap, then 84%, and falling closes 12%.
    LevelSmoother s;
    CHECK(near(s.step(1.0f), 0.6f, 1e-5f));
    CHECK(near(s.step(1.0f), 0.84f, 1e-5f));
    CHECK(near(s.step(0.0f), 0.84f * 0.88f, 1e-5f));
    CHECK(s.value() >= 0.0f && s.value() <= 1.0f);
    s.reset();
    CHECK(s.value() == 0.0f);
    CHECK(near(s.step(7.0f), 0.6f, 1e-5f));  // out-of-range readings are clamped first

    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed == 0 ? 0 : 1;
}
