// Tide: the number formats inside a GGUF file, and dot products against them.
//
// A weight row is never expanded to floats to multiply it. The activation vector is
// quantised once (to 8-bit blocks), and each row is multiplied in its own packed format.
// Every format has a plain C++ version, which is the definition, and the common ones have
// an AVX2 version that the tests hold to the plain one.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <vector>

#include "gguf.h"

namespace tide {

float half_to_float(uint16_t h);
uint16_t float_to_half(float f);
inline float bf16_to_float(uint16_t h) {
    uint32_t u = static_cast<uint32_t>(h) << 16;
    float f;
    std::memcpy(&f, &u, 4);
    return f;
}

// True when Tide can multiply rows of this type.
bool can_dot(GType t);

// Row of n elements to floats. Used for embeddings and norms, not for matrix products.
void dequantize_row(GType t, const uint8_t* src, float* dst, int64_t n);

struct BlockQ8K {  // 256 values
    float d;
    int8_t qs[256];
    int16_t bsums[16];  // sum of each 16 values
};

struct BlockQ8A {  // 32 values
    float d;
    float s;  // d * sum(qs)
    int8_t qs[32];
};

// An activation vector, ready to be multiplied against any row type.
struct QVec {
    int64_t n = 0;
    const float* f = nullptr;
    std::vector<BlockQ8K> k;   // when n is a multiple of 256
    std::vector<BlockQ8A> b;   // when n is a multiple of 32
    void set(const float* x, int64_t len);
};

// row (of type t, n elements) . x
float vec_dot(GType t, const uint8_t* row, const QVec& x);

// The plain versions, for the tests.
float vec_dot_ref(GType t, const uint8_t* row, const QVec& x);

bool simd_enabled();

// Attention helpers over the f16 key/value cache.
float dot_f16(const uint16_t* a, const float* b, int64_t n);
void axpy_f16(float a, const uint16_t* x, float* y, int64_t n);  // y += a * x
void to_f16(const float* x, uint16_t* y, int64_t n);

}  // namespace tide
