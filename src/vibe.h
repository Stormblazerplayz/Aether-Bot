// Turns sound levels into the number the page shows as "vibe". Pure: no devices, so it runs (and is tested) anywhere.
#pragma once

#include <cstddef>

namespace aether {

// Loudness of a block of samples from 0 (silence) to 1 (full scale). Measured as RMS on a decibel scale:
// -50 dB or quieter is 0, -6 dB or louder is 1, and the steps between are even in decibels.
float block_level(const float* samples, size_t count);

// Smooths the readings the page sees. It rises quickly on a beat and falls slowly, so the dot breathes
// instead of flickering.
class LevelSmoother {
public:
    float step(float target);
    float value() const { return value_; }
    void reset() { value_ = 0.0f; }

private:
    float value_ = 0.0f;
};

}  // namespace aether
