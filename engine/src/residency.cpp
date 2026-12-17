#include "residency.h"

#include <condition_variable>
#include <cstdint>
#include <deque>
#include <mutex>
#include <thread>
#include <vector>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <sys/mman.h>
#include <unistd.h>
#endif

namespace tide {

namespace {
size_t page_size() {
#ifdef _WIN32
    static size_t ps = [] {
        SYSTEM_INFO si;
        GetSystemInfo(&si);
        return static_cast<size_t>(si.dwPageSize);
    }();
#else
    static size_t ps = static_cast<size_t>(sysconf(_SC_PAGESIZE));
#endif
    return ps;
}

#ifdef _WIN32
struct RangeEntry {
    PVOID VirtualAddress;
    SIZE_T NumberOfBytes;
};
using PrefetchFn = BOOL(WINAPI*)(HANDLE, ULONG_PTR, RangeEntry*, ULONG);
PrefetchFn prefetch_fn() {
    // Windows 8 and later. Looked up rather than linked, so a missing export is not fatal.
    static PrefetchFn fn = reinterpret_cast<PrefetchFn>(
        reinterpret_cast<void*>(GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "PrefetchVirtualMemory")));
    return fn;
}
#endif
}  // namespace

namespace {

// The read-ahead runs on one background thread. On Windows PrefetchVirtualMemory waits until the
// pages are in RAM, so calling it on the thread that is computing stalled every token for the
// whole read (measured: 584 ms per token on the 30B). Requests queue here instead; when the queue
// is far behind, new ones are dropped, which only costs a cache miss later.
struct Range { uintptr_t start, end; };
std::mutex g_mu;
std::condition_variable g_cv;
std::deque<Range> g_queue;
bool g_started = false;
const size_t kMaxQueued = 4096;

void read_ahead(uintptr_t start, uintptr_t end) {
#ifdef _WIN32
    if (PrefetchFn fn = prefetch_fn()) {
        RangeEntry e{reinterpret_cast<PVOID>(start), static_cast<SIZE_T>(end - start)};
        fn(GetCurrentProcess(), 1, &e, 0);
    }
#else
    madvise(reinterpret_cast<void*>(start), end - start, MADV_WILLNEED);
#endif
}

void worker_loop() {
    for (;;) {
        Range r;
        {
            std::unique_lock<std::mutex> lk(g_mu);
            g_cv.wait(lk, [] { return !g_queue.empty(); });
            r = g_queue.front();
            g_queue.pop_front();
        }
        read_ahead(r.start, r.end);
    }
}

}  // namespace

void prefetch(const void* p, size_t bytes) {
    if (!p || bytes == 0) return;
    const size_t ps = page_size();
    uintptr_t start = reinterpret_cast<uintptr_t>(p) & ~(ps - 1);
    uintptr_t end = reinterpret_cast<uintptr_t>(p) + bytes;
    std::unique_lock<std::mutex> lk(g_mu);
    if (!g_started) {
        g_started = true;
        std::thread(worker_loop).detach();
    }
    if (g_queue.size() >= kMaxQueued) return;
    g_queue.push_back(Range{start, end});
    lk.unlock();
    g_cv.notify_one();
}

double resident_fraction(const void* p, size_t bytes) {
#ifdef _WIN32
    (void)p;
    (void)bytes;
    return -1;
#else
    const size_t ps = page_size();
    uintptr_t start = reinterpret_cast<uintptr_t>(p) & ~(ps - 1);
    uintptr_t end = reinterpret_cast<uintptr_t>(p) + bytes;
    size_t pages = (end - start + ps - 1) / ps;
    std::vector<unsigned char> v(pages);
    if (mincore(reinterpret_cast<void*>(start), end - start, v.data()) != 0) return -1;
    size_t in = 0;
    for (unsigned char c : v) in += c & 1;
    return pages ? static_cast<double>(in) / static_cast<double>(pages) : 1.0;
#endif
}

}  // namespace tide

namespace tide {

size_t limit_working_set(uint64_t budget_bytes, const std::vector<std::pair<const void*, size_t>>& pins) {
#ifdef _WIN32
    if (budget_bytes == 0) return 0;
    const size_t ps = page_size();
    std::vector<std::pair<uintptr_t, size_t>> ranges;
    size_t pinned = 0;
    const size_t allow = static_cast<size_t>(budget_bytes / 2);
    for (const auto& [p, bytes] : pins) {
        if (!p || bytes == 0 || pinned + bytes > allow) continue;
        uintptr_t start = reinterpret_cast<uintptr_t>(p) & ~(ps - 1);
        uintptr_t end = reinterpret_cast<uintptr_t>(p) + bytes;
        ranges.emplace_back(start, end - start);
        pinned += bytes;
    }
    // The minimum has to cover the locked pages, with some slack for the rest of the process.
    SIZE_T min_ws = static_cast<SIZE_T>(pinned + (32u << 20));
    if (min_ws > budget_bytes) min_ws = static_cast<SIZE_T>(budget_bytes);
    if (!SetProcessWorkingSetSizeEx(GetCurrentProcess(), min_ws, static_cast<SIZE_T>(budget_bytes),
                                    QUOTA_LIMITS_HARDWS_MAX_ENABLE)) {
        return 0;
    }
    size_t locked = 0;
    for (const auto& [start, len] : ranges) {
        if (VirtualLock(reinterpret_cast<void*>(start), len)) locked += len;
    }
    return locked;
#else
    (void)budget_bytes;
    (void)pins;
    return 0;
#endif
}

}  // namespace tide
