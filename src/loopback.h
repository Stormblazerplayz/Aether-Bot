// Hears what this PC is playing (WASAPI loopback). Nothing is recorded, saved or sent: only a loudness number is kept.
#pragma once

#include <atomic>
#include <thread>

#include "vibe.h"

namespace aether {

class SystemLevel {
public:
    static SystemLevel& instance();
    // Starts listening the first time it is asked. Returns 0 when nothing plays or the sound device is unavailable.
    float level();
    bool active() const { return active_.load(); }

    SystemLevel(const SystemLevel&) = delete;
    SystemLevel& operator=(const SystemLevel&) = delete;
    ~SystemLevel();

private:
    SystemLevel() = default;
    void start();
    void run();

    std::atomic<float> level_{0.0f};
    std::atomic<bool> active_{false};
    std::atomic<bool> started_{false};
    std::atomic<bool> running_{false};
    std::thread thread_;
};

}  // namespace aether
