// Tide: a small pool of worker threads for splitting a matrix product by rows.
//
// A token makes a few hundred parallel jobs (several per layer), so starting a job has to
// cost microseconds, not the tens of microseconds a condition variable costs. Workers spin
// briefly between jobs and only sleep when nothing has come for a while.
#pragma once

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <mutex>
#include <thread>
#include <vector>

namespace tide {

class ThreadPool {
public:
    explicit ThreadPool(int threads);
    ~ThreadPool();
    ThreadPool(const ThreadPool&) = delete;
    ThreadPool& operator=(const ThreadPool&) = delete;

    int size() const { return static_cast<int>(workers_.size()) + 1; }

    // Calls fn(begin, end) over [0, n) in chunks of `grain`, on every thread including this one.
    // Returns when all of it is done.
    void run(int64_t n, int64_t grain, const std::function<void(int64_t, int64_t)>& fn);

private:
    void worker();
    void work();

    std::vector<std::thread> workers_;
    std::atomic<uint64_t> generation_{0};
    std::atomic<int64_t> next_{0};
    std::atomic<int> busy_{0};
    std::atomic<bool> quit_{false};
    int64_t n_ = 0;
    int64_t grain_ = 1;
    const std::function<void(int64_t, int64_t)>* fn_ = nullptr;
    std::mutex sleep_lock_;
    std::condition_variable wake_;
    std::atomic<int> sleepers_{0};
};

}  // namespace tide
