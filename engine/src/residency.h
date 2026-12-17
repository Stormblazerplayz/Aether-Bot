// Tide: asking the operating system to read parts of the model file before they are needed.
//
// The weights are mapped, so a page that is not in RAM is read from disk the moment a thread
// touches it: one small read at a time, with every thread waiting. When the router has picked
// a token's experts, Tide already knows every byte the next few milliseconds will touch, and
// asks for all of it at once. The disk then gets many reads in flight instead of one.
#pragma once

#include <cstddef>
#include <cstdint>
#include <utility>
#include <vector>

namespace tide {

void prefetch(const void* p, size_t bytes);

// How much of [p, p + bytes) is in RAM right now, 0..1 (for the benchmark; -1 if unknown).
double resident_fraction(const void* p, size_t bytes);

// Caps this process's RAM use at budget_bytes (0 = no cap). On Windows that is a hard working-set
// maximum: pages above it go back to the file or the page cache, and mapped weights are read again
// from the model file when they are next needed. Up to half the budget of the given ranges is
// locked in RAM first (the always-used weights), so they never have to be read again.
// Returns the bytes locked. Linux: no-op, returns 0.
size_t limit_working_set(uint64_t budget_bytes, const std::vector<std::pair<const void*, size_t>>& pins);

}  // namespace tide
