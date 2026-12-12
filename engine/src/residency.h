// Tide: asking the operating system to read parts of the model file before they are needed.
//
// The weights are mapped, so a page that is not in RAM is read from disk the moment a thread
// touches it: one small read at a time, with every thread waiting. When the router has picked
// a token's experts, Tide already knows every byte the next few milliseconds will touch, and
// asks for all of it at once. The disk then gets many reads in flight instead of one.
#pragma once

#include <cstddef>

namespace tide {

void prefetch(const void* p, size_t bytes);

// How much of [p, p + bytes) is in RAM right now, 0..1 (for the benchmark; -1 if unknown).
double resident_fraction(const void* p, size_t bytes);

}  // namespace tide
