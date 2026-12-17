#include "threads.h"

#if defined(__x86_64__) || defined(_M_X64) || defined(__i386__)
#include <immintrin.h>
#define TIDE_PAUSE() _mm_pause()
#else
#define TIDE_PAUSE() std::this_thread::yield()
#endif

namespace tide {

namespace {
constexpr int kSpins = 1 << 17;  // about a millisecond of waiting before a worker sleeps
}

ThreadPool::ThreadPool(int threads) {
    if (threads < 1) threads = 1;
    for (int i = 1; i < threads; i++) workers_.emplace_back([this] { worker(); });
}

ThreadPool::~ThreadPool() {
    quit_.store(true);
    {
        std::lock_guard<std::mutex> g(sleep_lock_);
        generation_.fetch_add(1);
    }
    wake_.notify_all();
    for (std::thread& t : workers_) t.join();
}

void ThreadPool::work() {
    for (;;) {
        int64_t i = next_.fetch_add(grain_);
        if (i >= n_) return;
        (*fn_)(i, i + grain_ < n_ ? i + grain_ : n_);
    }
}

void ThreadPool::run(int64_t n, int64_t grain, const std::function<void(int64_t, int64_t)>& fn) {
    if (n <= 0) return;
    if (grain < 1) grain = 1;
    if (workers_.empty() || n <= grain) {
        fn(0, n);
        return;
    }
    n_ = n;
    grain_ = grain;
    fn_ = &fn;
    next_.store(0);
    busy_.store(static_cast<int>(workers_.size()));
    generation_.fetch_add(1);
    if (sleepers_.load() > 0) {
        std::lock_guard<std::mutex> g(sleep_lock_);
        wake_.notify_all();
    }
    work();
    while (busy_.load() != 0) TIDE_PAUSE();
}

void ThreadPool::worker() {
    uint64_t seen = 0;  // the pool starts at generation 0, before any run()
    for (;;) {
        int spins = 0;
        while (generation_.load() == seen) {
            if (++spins < kSpins) {
                TIDE_PAUSE();
                continue;
            }
            std::unique_lock<std::mutex> lock(sleep_lock_);
            sleepers_.fetch_add(1);
            wake_.wait(lock, [&] { return generation_.load() != seen; });
            sleepers_.fetch_sub(1);
        }
        seen = generation_.load();
        if (quit_.load()) return;
        work();
        busy_.fetch_sub(1);
    }
}

}  // namespace tide
