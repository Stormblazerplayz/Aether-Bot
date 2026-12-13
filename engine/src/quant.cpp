#include "quant.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#if defined(__AVX2__) && defined(__FMA__) && defined(__F16C__)
#define TIDE_AVX2 1
#include <immintrin.h>
#elif defined(_MSC_VER) && defined(__AVX2__)
#define TIDE_AVX2 1
#include <immintrin.h>
#endif

namespace tide {

namespace {

float half_slow(uint16_t h) {
    uint32_t sign = (h & 0x8000u) << 16;
    uint32_t exp = (h >> 10) & 0x1f;
    uint32_t man = h & 0x3ffu;
    uint32_t bits;
    if (exp == 0) {
        if (man == 0) {
            bits = sign;
        } else {  // subnormal: renormalise
            int e = -1;
            do {
                e++;
                man <<= 1;
            } while ((man & 0x400u) == 0);
            bits = sign | static_cast<uint32_t>(127 - 15 - e) << 23 | (man & 0x3ffu) << 13;
        }
    } else if (exp == 31) {
        bits = sign | 0x7f800000u | man << 13;
    } else {
        bits = sign | (exp + 127 - 15) << 23 | man << 13;
    }
    float f;
    std::memcpy(&f, &bits, 4);
    return f;
}

struct HalfTable {
    float v[65536];
    HalfTable() {
        for (uint32_t i = 0; i < 65536; i++) v[i] = half_slow(static_cast<uint16_t>(i));
    }
};

const HalfTable& halves() {
    static const HalfTable table;
    return table;
}

inline uint16_t rd16(const uint8_t* p) {
    uint16_t v;
    std::memcpy(&v, p, 2);
    return v;
}
inline uint32_t rd32(const uint8_t* p) {
    uint32_t v;
    std::memcpy(&v, p, 4);
    return v;
}
inline float h2f(const uint8_t* p) { return halves().v[rd16(p)]; }

// Q4_K / Q5_K pack eight 6-bit scales and eight 6-bit mins into 12 bytes.
inline void scale_min_k4(int j, const uint8_t* q, uint8_t& d, uint8_t& m) {
    if (j < 4) {
        d = q[j] & 63;
        m = q[j + 4] & 63;
    } else {
        d = static_cast<uint8_t>((q[j + 4] & 0xF) | ((q[j - 4] >> 6) << 4));
        m = static_cast<uint8_t>((q[j + 4] >> 4) | ((q[j] >> 6) << 4));
    }
}

// ---------------------------------------------------------------- dequantisation

void deq_q4_0(const uint8_t* b, float* y) {
    float d = h2f(b);
    const uint8_t* qs = b + 2;
    for (int j = 0; j < 16; j++) {
        y[j] = static_cast<float>((qs[j] & 0xF) - 8) * d;
        y[j + 16] = static_cast<float>((qs[j] >> 4) - 8) * d;
    }
}
void deq_q4_1(const uint8_t* b, float* y) {
    float d = h2f(b), m = h2f(b + 2);
    const uint8_t* qs = b + 4;
    for (int j = 0; j < 16; j++) {
        y[j] = static_cast<float>(qs[j] & 0xF) * d + m;
        y[j + 16] = static_cast<float>(qs[j] >> 4) * d + m;
    }
}
void deq_q5_0(const uint8_t* b, float* y) {
    float d = h2f(b);
    uint32_t qh = rd32(b + 2);
    const uint8_t* qs = b + 6;
    for (int j = 0; j < 16; j++) {
        int x0 = (qs[j] & 0xF) | static_cast<int>(((qh >> j) & 1u) << 4);
        int x1 = (qs[j] >> 4) | static_cast<int>(((qh >> (j + 16)) & 1u) << 4);
        y[j] = static_cast<float>(x0 - 16) * d;
        y[j + 16] = static_cast<float>(x1 - 16) * d;
    }
}
void deq_q5_1(const uint8_t* b, float* y) {
    float d = h2f(b), m = h2f(b + 2);
    uint32_t qh = rd32(b + 4);
    const uint8_t* qs = b + 8;
    for (int j = 0; j < 16; j++) {
        int x0 = (qs[j] & 0xF) | static_cast<int>(((qh >> j) & 1u) << 4);
        int x1 = (qs[j] >> 4) | static_cast<int>(((qh >> (j + 16)) & 1u) << 4);
        y[j] = static_cast<float>(x0) * d + m;
        y[j + 16] = static_cast<float>(x1) * d + m;
    }
}
void deq_q8_0(const uint8_t* b, float* y) {
    float d = h2f(b);
    const int8_t* qs = reinterpret_cast<const int8_t*>(b + 2);
    for (int j = 0; j < 32; j++) y[j] = static_cast<float>(qs[j]) * d;
}
void deq_q4_k(const uint8_t* b, float* y) {
    float d = h2f(b), dmin = h2f(b + 2);
    const uint8_t* sc = b + 4;
    const uint8_t* q = b + 16;
    int is = 0;
    for (int j = 0; j < 256; j += 64) {
        uint8_t s, m;
        scale_min_k4(is, sc, s, m);
        float d1 = d * s, m1 = dmin * m;
        scale_min_k4(is + 1, sc, s, m);
        float d2 = d * s, m2 = dmin * m;
        for (int l = 0; l < 32; l++) *y++ = d1 * static_cast<float>(q[l] & 0xF) - m1;
        for (int l = 0; l < 32; l++) *y++ = d2 * static_cast<float>(q[l] >> 4) - m2;
        q += 32;
        is += 2;
    }
}
void deq_q5_k(const uint8_t* b, float* y) {
    float d = h2f(b), dmin = h2f(b + 2);
    const uint8_t* sc = b + 4;
    const uint8_t* qh = b + 16;
    const uint8_t* ql = b + 48;
    int is = 0;
    uint8_t u1 = 1, u2 = 2;
    for (int j = 0; j < 256; j += 64) {
        uint8_t s, m;
        scale_min_k4(is, sc, s, m);
        float d1 = d * s, m1 = dmin * m;
        scale_min_k4(is + 1, sc, s, m);
        float d2 = d * s, m2 = dmin * m;
        for (int l = 0; l < 32; l++) *y++ = d1 * static_cast<float>((ql[l] & 0xF) + (qh[l] & u1 ? 16 : 0)) - m1;
        for (int l = 0; l < 32; l++) *y++ = d2 * static_cast<float>((ql[l] >> 4) + (qh[l] & u2 ? 16 : 0)) - m2;
        ql += 32;
        is += 2;
        u1 = static_cast<uint8_t>(u1 << 2);
        u2 = static_cast<uint8_t>(u2 << 2);
    }
}
void deq_q6_k(const uint8_t* b, float* y) {
    const uint8_t* ql = b;
    const uint8_t* qh = b + 128;
    const int8_t* sc = reinterpret_cast<const int8_t*>(b + 192);
    float d = h2f(b + 208);
    for (int n = 0; n < 256; n += 128) {
        for (int l = 0; l < 32; l++) {
            int is = l / 16;
            int q1 = ((ql[l] & 0xF) | (((qh[l] >> 0) & 3) << 4)) - 32;
            int q2 = ((ql[l + 32] & 0xF) | (((qh[l] >> 2) & 3) << 4)) - 32;
            int q3 = ((ql[l] >> 4) | (((qh[l] >> 4) & 3) << 4)) - 32;
            int q4 = ((ql[l + 32] >> 4) | (((qh[l] >> 6) & 3) << 4)) - 32;
            y[l] = d * sc[is + 0] * static_cast<float>(q1);
            y[l + 32] = d * sc[is + 2] * static_cast<float>(q2);
            y[l + 64] = d * sc[is + 4] * static_cast<float>(q3);
            y[l + 96] = d * sc[is + 6] * static_cast<float>(q4);
        }
        y += 128;
        ql += 64;
        qh += 32;
        sc += 8;
    }
}

// Q3_K: 256 weights in 16 groups of 16. Each weight is 2 low bits plus one high bit (hmask),
// minus 4 when the high bit is clear. The 16 group scales are 6-bit, packed into 12 bytes,
// stored with an offset of 32. Unpacked the same way as ggml's reference.
// The 16 group scales: six bits each, packed into 12 bytes at offset 96, stored with an offset of 32.
void q3k_scales(const uint8_t* b, int8_t* sc) {
    uint32_t aux[4];
    std::memcpy(aux, b + 96, 12);
    const uint32_t k1 = 0x03030303u, k2 = 0x0f0f0f0fu;
    const uint32_t tmp = aux[2];
    aux[2] = ((aux[0] >> 4) & k2) | (((tmp >> 4) & k1) << 4);
    aux[3] = ((aux[1] >> 4) & k2) | (((tmp >> 6) & k1) << 4);
    aux[0] = (aux[0] & k2) | (((tmp >> 0) & k1) << 4);
    aux[1] = (aux[1] & k2) | (((tmp >> 2) & k1) << 4);
    const int8_t* s8 = reinterpret_cast<const int8_t*>(aux);
    for (int g = 0; g < 16; g++) sc[g] = static_cast<int8_t>(s8[g] - 32);
}

void q3k_unpack(const uint8_t* b, int8_t* w, int8_t* sc) {
    q3k_scales(b, sc);
    const uint8_t* hm = b;
    const uint8_t* q = b + 32;
    uint8_t m = 1;
    for (int c = 0; c < 2; c++) {
        int shift = 0;
        for (int j = 0; j < 4; j++) {
            for (int l = 0; l < 16; l++) {
                w[128 * c + 32 * j + l] = static_cast<int8_t>(((q[32 * c + l] >> shift) & 3) - ((hm[l] & m) ? 0 : 4));
                w[128 * c + 32 * j + 16 + l] = static_cast<int8_t>(((q[32 * c + 16 + l] >> shift) & 3) - ((hm[16 + l] & m) ? 0 : 4));
            }
            shift += 2;
            m <<= 1;
        }
    }
}

void deq_q3_k(const uint8_t* b, float* y) {
    int8_t w[256], sc[16];
    q3k_unpack(b, w, sc);
    const float d = h2f(b + 108);
    for (int i = 0; i < 256; i++) y[i] = d * static_cast<float>(sc[i / 16]) * static_cast<float>(w[i]);
}

// ---------------------------------------------------------------- plain dot products

float dot_f32_ref(const uint8_t* row, const float* x, int64_t n) {
    double s = 0;
    for (int64_t i = 0; i < n; i++) {
        float w;
        std::memcpy(&w, row + 4 * i, 4);
        s += static_cast<double>(w) * x[i];
    }
    return static_cast<float>(s);
}
float dot_f16_ref(const uint8_t* row, const float* x, int64_t n) {
    double s = 0;
    for (int64_t i = 0; i < n; i++) s += static_cast<double>(h2f(row + 2 * i)) * x[i];
    return static_cast<float>(s);
}
float dot_bf16_ref(const uint8_t* row, const float* x, int64_t n) {
    double s = 0;
    for (int64_t i = 0; i < n; i++) s += static_cast<double>(bf16_to_float(rd16(row + 2 * i))) * x[i];
    return static_cast<float>(s);
}

// The 32-block formats against 8-bit activation blocks.
float dot_q4_0_ref(const uint8_t* row, const QVec& x) {
    float s = 0;
    for (size_t i = 0; i < x.b.size(); i++) {
        const uint8_t* b = row + 18 * i;
        const BlockQ8A& y = x.b[i];
        int sum = 0;
        for (int j = 0; j < 16; j++) {
            sum += ((b[2 + j] & 0xF) - 8) * y.qs[j];
            sum += ((b[2 + j] >> 4) - 8) * y.qs[j + 16];
        }
        s += h2f(b) * y.d * static_cast<float>(sum);
    }
    return s;
}
float dot_q4_1_ref(const uint8_t* row, const QVec& x) {
    float s = 0;
    for (size_t i = 0; i < x.b.size(); i++) {
        const uint8_t* b = row + 20 * i;
        const BlockQ8A& y = x.b[i];
        int sum = 0;
        for (int j = 0; j < 16; j++) {
            sum += (b[4 + j] & 0xF) * y.qs[j];
            sum += (b[4 + j] >> 4) * y.qs[j + 16];
        }
        s += h2f(b) * y.d * static_cast<float>(sum) + h2f(b + 2) * y.s;
    }
    return s;
}
float dot_q5_0_ref(const uint8_t* row, const QVec& x) {
    float s = 0;
    for (size_t i = 0; i < x.b.size(); i++) {
        const uint8_t* b = row + 22 * i;
        const BlockQ8A& y = x.b[i];
        uint32_t qh = rd32(b + 2);
        int sum = 0;
        for (int j = 0; j < 16; j++) {
            int x0 = (b[6 + j] & 0xF) | static_cast<int>(((qh >> j) & 1u) << 4);
            int x1 = (b[6 + j] >> 4) | static_cast<int>(((qh >> (j + 16)) & 1u) << 4);
            sum += (x0 - 16) * y.qs[j] + (x1 - 16) * y.qs[j + 16];
        }
        s += h2f(b) * y.d * static_cast<float>(sum);
    }
    return s;
}
float dot_q5_1_ref(const uint8_t* row, const QVec& x) {
    float s = 0;
    for (size_t i = 0; i < x.b.size(); i++) {
        const uint8_t* b = row + 24 * i;
        const BlockQ8A& y = x.b[i];
        uint32_t qh = rd32(b + 4);
        int sum = 0;
        for (int j = 0; j < 16; j++) {
            int x0 = (b[8 + j] & 0xF) | static_cast<int>(((qh >> j) & 1u) << 4);
            int x1 = (b[8 + j] >> 4) | static_cast<int>(((qh >> (j + 16)) & 1u) << 4);
            sum += x0 * y.qs[j] + x1 * y.qs[j + 16];
        }
        s += h2f(b) * y.d * static_cast<float>(sum) + h2f(b + 2) * y.s;
    }
    return s;
}
float dot_q8_0_ref(const uint8_t* row, const QVec& x) {
    float s = 0;
    for (size_t i = 0; i < x.b.size(); i++) {
        const uint8_t* b = row + 34 * i;
        const int8_t* q = reinterpret_cast<const int8_t*>(b + 2);
        const BlockQ8A& y = x.b[i];
        int sum = 0;
        for (int j = 0; j < 32; j++) sum += q[j] * y.qs[j];
        s += h2f(b) * y.d * static_cast<float>(sum);
    }
    return s;
}

// The 256-block formats against 8-bit 256-blocks.
float dot_q4_k_ref(const uint8_t* row, const QVec& x) {
    float s = 0;
    for (size_t i = 0; i < x.k.size(); i++) {
        const uint8_t* b = row + 144 * i;
        const BlockQ8K& y = x.k[i];
        const uint8_t* q = b + 16;
        int sumi = 0, summ = 0;
        for (int j = 0; j < 4; j++) {
            uint8_t s1, m1, s2, m2;
            scale_min_k4(2 * j, b + 4, s1, m1);
            scale_min_k4(2 * j + 1, b + 4, s2, m2);
            int a = 0, c = 0;
            for (int l = 0; l < 32; l++) {
                a += (q[32 * j + l] & 0xF) * y.qs[64 * j + l];
                c += (q[32 * j + l] >> 4) * y.qs[64 * j + 32 + l];
            }
            sumi += s1 * a + s2 * c;
            summ += m1 * (y.bsums[4 * j] + y.bsums[4 * j + 1]) + m2 * (y.bsums[4 * j + 2] + y.bsums[4 * j + 3]);
        }
        s += h2f(b) * y.d * static_cast<float>(sumi) - h2f(b + 2) * y.d * static_cast<float>(summ);
    }
    return s;
}
float dot_q5_k_ref(const uint8_t* row, const QVec& x) {
    float s = 0;
    for (size_t i = 0; i < x.k.size(); i++) {
        const uint8_t* b = row + 176 * i;
        const BlockQ8K& y = x.k[i];
        const uint8_t* qh = b + 16;
        const uint8_t* ql = b + 48;
        int sumi = 0, summ = 0;
        for (int j = 0; j < 4; j++) {
            uint8_t s1, m1, s2, m2;
            scale_min_k4(2 * j, b + 4, s1, m1);
            scale_min_k4(2 * j + 1, b + 4, s2, m2);
            int a = 0, c = 0;
            for (int l = 0; l < 32; l++) {
                int lo = (ql[32 * j + l] & 0xF) | (((qh[l] >> (2 * j)) & 1) << 4);
                int hi = (ql[32 * j + l] >> 4) | (((qh[l] >> (2 * j + 1)) & 1) << 4);
                a += lo * y.qs[64 * j + l];
                c += hi * y.qs[64 * j + 32 + l];
            }
            sumi += s1 * a + s2 * c;
            summ += m1 * (y.bsums[4 * j] + y.bsums[4 * j + 1]) + m2 * (y.bsums[4 * j + 2] + y.bsums[4 * j + 3]);
        }
        s += h2f(b) * y.d * static_cast<float>(sumi) - h2f(b + 2) * y.d * static_cast<float>(summ);
    }
    return s;
}
float dot_q6_k_ref(const uint8_t* row, const QVec& x) {
    float s = 0;
    for (size_t i = 0; i < x.k.size(); i++) {
        const uint8_t* b = row + 210 * i;
        const BlockQ8K& y = x.k[i];
        const uint8_t* ql = b;
        const uint8_t* qh = b + 128;
        const int8_t* sc = reinterpret_cast<const int8_t*>(b + 192);
        int sumi = 0;
        for (int h = 0; h < 2; h++) {
            int g[8] = {0};
            for (int l = 0; l < 32; l++) {
                int q1 = (ql[64 * h + l] & 0xF) | (((qh[32 * h + l] >> 0) & 3) << 4);
                int q2 = (ql[64 * h + l + 32] & 0xF) | (((qh[32 * h + l] >> 2) & 3) << 4);
                int q3 = (ql[64 * h + l] >> 4) | (((qh[32 * h + l] >> 4) & 3) << 4);
                int q4 = (ql[64 * h + l + 32] >> 4) | (((qh[32 * h + l] >> 6) & 3) << 4);
                const int8_t* yq = y.qs + 128 * h;
                g[0 + l / 16] += (q1 - 32) * yq[l];
                g[2 + l / 16] += (q2 - 32) * yq[l + 32];
                g[4 + l / 16] += (q3 - 32) * yq[l + 64];
                g[6 + l / 16] += (q4 - 32) * yq[l + 96];
            }
            for (int k = 0; k < 8; k++) sumi += sc[8 * h + k] * g[k];
        }
        s += h2f(b + 208) * y.d * static_cast<float>(sumi);
    }
    return s;
}

float dot_q3_k_ref(const uint8_t* row, const QVec& x) {
    float s = 0;
    for (size_t i = 0; i < x.k.size(); i++) {
        const uint8_t* b = row + 110 * i;
        const BlockQ8K& y = x.k[i];
        int8_t w[256], sc[16];
        q3k_unpack(b, w, sc);
        int sumi = 0;
        for (int g = 0; g < 16; g++) {
            int gs = 0;
            for (int l = 0; l < 16; l++) gs += static_cast<int>(y.qs[16 * g + l]) * static_cast<int>(w[16 * g + l]);
            sumi += static_cast<int>(sc[g]) * gs;
        }
        s += h2f(b + 108) * y.d * static_cast<float>(sumi);
    }
    return s;
}

#ifdef TIDE_AVX2
// ---------------------------------------------------------------- AVX2
// Half to float by the F16C instruction. The table in halves() is 256 KB and misses the cache.
inline float h2f_hw(const uint8_t* p) { return _mm_cvtss_f32(_mm_cvtph_ps(_mm_cvtsi32_si128(rd16(p)))); }

inline float hsum_ps(__m256 v) {
    __m128 lo = _mm256_castps256_ps128(v), hi = _mm256_extractf128_ps(v, 1);
    lo = _mm_add_ps(lo, hi);
    lo = _mm_add_ps(lo, _mm_movehl_ps(lo, lo));
    lo = _mm_add_ss(lo, _mm_movehdup_ps(lo));
    return _mm_cvtss_f32(lo);
}

inline __m256i mul_sum_i8(__m256i a, __m256i b) {  // signed a . signed b, as 8 int32
    const __m256i ax = _mm256_sign_epi8(a, a);
    const __m256i sy = _mm256_sign_epi8(b, a);
    return _mm256_madd_epi16(_mm256_maddubs_epi16(ax, sy), _mm256_set1_epi16(1));
}

float dot_f32_avx(const uint8_t* row, const float* x, int64_t n) {
    const float* w = reinterpret_cast<const float*>(row);
    __m256 a0 = _mm256_setzero_ps(), a1 = _mm256_setzero_ps();
    int64_t i = 0;
    for (; i + 16 <= n; i += 16) {
        a0 = _mm256_fmadd_ps(_mm256_loadu_ps(w + i), _mm256_loadu_ps(x + i), a0);
        a1 = _mm256_fmadd_ps(_mm256_loadu_ps(w + i + 8), _mm256_loadu_ps(x + i + 8), a1);
    }
    float s = hsum_ps(_mm256_add_ps(a0, a1));
    for (; i < n; i++) s += w[i] * x[i];
    return s;
}
float dot_f16_avx(const uint8_t* row, const float* x, int64_t n) {
    __m256 a0 = _mm256_setzero_ps(), a1 = _mm256_setzero_ps();
    int64_t i = 0;
    for (; i + 16 <= n; i += 16) {
        __m256 w0 = _mm256_cvtph_ps(_mm_loadu_si128(reinterpret_cast<const __m128i*>(row + 2 * i)));
        __m256 w1 = _mm256_cvtph_ps(_mm_loadu_si128(reinterpret_cast<const __m128i*>(row + 2 * i + 16)));
        a0 = _mm256_fmadd_ps(w0, _mm256_loadu_ps(x + i), a0);
        a1 = _mm256_fmadd_ps(w1, _mm256_loadu_ps(x + i + 8), a1);
    }
    float s = hsum_ps(_mm256_add_ps(a0, a1));
    for (; i < n; i++) s += h2f_hw(row + 2 * i) * x[i];
    return s;
}
float dot_bf16_avx(const uint8_t* row, const float* x, int64_t n) {
    __m256 a0 = _mm256_setzero_ps();
    int64_t i = 0;
    for (; i + 8 <= n; i += 8) {
        __m256i h = _mm256_cvtepu16_epi32(_mm_loadu_si128(reinterpret_cast<const __m128i*>(row + 2 * i)));
        __m256 w = _mm256_castsi256_ps(_mm256_slli_epi32(h, 16));
        a0 = _mm256_fmadd_ps(w, _mm256_loadu_ps(x + i), a0);
    }
    float s = hsum_ps(a0);
    for (; i < n; i++) s += bf16_to_float(rd16(row + 2 * i)) * x[i];
    return s;
}

float dot_q8_0_avx(const uint8_t* row, const QVec& x) {
    __m256 acc = _mm256_setzero_ps();
    for (size_t i = 0; i < x.b.size(); i++) {
        const uint8_t* b = row + 34 * i;
        __m256i qx = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(b + 2));
        __m256i qy = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(x.b[i].qs));
        __m256 p = _mm256_cvtepi32_ps(mul_sum_i8(qx, qy));
        acc = _mm256_fmadd_ps(_mm256_set1_ps(h2f_hw(b) * x.b[i].d), p, acc);
    }
    return hsum_ps(acc);
}

float dot_q4_0_avx(const uint8_t* row, const QVec& x) {
    __m256 acc = _mm256_setzero_ps();
    const __m128i m4 = _mm_set1_epi8(0x0F);
    const __m256i eight = _mm256_set1_epi8(8);
    for (size_t i = 0; i < x.b.size(); i++) {
        const uint8_t* b = row + 18 * i;
        __m128i raw = _mm_loadu_si128(reinterpret_cast<const __m128i*>(b + 2));
        __m128i lo = _mm_and_si128(raw, m4);
        __m128i hi = _mm_and_si128(_mm_srli_epi16(raw, 4), m4);
        __m256i qx = _mm256_sub_epi8(_mm256_set_m128i(hi, lo), eight);
        __m256i qy = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(x.b[i].qs));
        __m256 p = _mm256_cvtepi32_ps(mul_sum_i8(qx, qy));
        acc = _mm256_fmadd_ps(_mm256_set1_ps(h2f_hw(b) * x.b[i].d), p, acc);
    }
    return hsum_ps(acc);
}

float dot_q4_k_avx(const uint8_t* row, const QVec& x) {
    const __m256i m4 = _mm256_set1_epi8(0x0F);
    __m256 acc = _mm256_setzero_ps();
    float minus = 0;
    for (size_t i = 0; i < x.k.size(); i++) {
        const uint8_t* b = row + 144 * i;
        const BlockQ8K& y = x.k[i];
        // The eight 6-bit scales and mins, unpacked without branches (j < 4 and j >= 4 both done here).
        const uint8_t* s = b + 4;
        uint8_t sc[8] = {static_cast<uint8_t>(s[0] & 63), static_cast<uint8_t>(s[1] & 63),
                         static_cast<uint8_t>(s[2] & 63), static_cast<uint8_t>(s[3] & 63),
                         static_cast<uint8_t>((s[8] & 0xF) | ((s[0] >> 6) << 4)),
                         static_cast<uint8_t>((s[9] & 0xF) | ((s[1] >> 6) << 4)),
                         static_cast<uint8_t>((s[10] & 0xF) | ((s[2] >> 6) << 4)),
                         static_cast<uint8_t>((s[11] & 0xF) | ((s[3] >> 6) << 4))};
        uint8_t mn[8] = {static_cast<uint8_t>(s[4] & 63), static_cast<uint8_t>(s[5] & 63),
                         static_cast<uint8_t>(s[6] & 63), static_cast<uint8_t>(s[7] & 63),
                         static_cast<uint8_t>((s[8] >> 4) | ((s[4] >> 6) << 4)),
                         static_cast<uint8_t>((s[9] >> 4) | ((s[5] >> 6) << 4)),
                         static_cast<uint8_t>((s[10] >> 4) | ((s[6] >> 6) << 4)),
                         static_cast<uint8_t>((s[11] >> 4) | ((s[7] >> 6) << 4))};
        const uint8_t* q = b + 16;
        __m256i sumi = _mm256_setzero_si256();
        for (int j = 0; j < 4; j++) {
            __m256i bits = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(q + 32 * j));
            __m256i lo = _mm256_and_si256(bits, m4);
            __m256i hi = _mm256_and_si256(_mm256_srli_epi16(bits, 4), m4);
            __m256i plo = _mm256_maddubs_epi16(lo, _mm256_loadu_si256(reinterpret_cast<const __m256i*>(y.qs + 64 * j)));
            __m256i phi = _mm256_maddubs_epi16(hi, _mm256_loadu_si256(reinterpret_cast<const __m256i*>(y.qs + 64 * j + 32)));
            sumi = _mm256_add_epi32(sumi, _mm256_madd_epi16(plo, _mm256_set1_epi16(sc[2 * j])));
            sumi = _mm256_add_epi32(sumi, _mm256_madd_epi16(phi, _mm256_set1_epi16(sc[2 * j + 1])));
        }
        int summ = 0;
        for (int j = 0; j < 8; j++) summ += mn[j] * (y.bsums[2 * j] + y.bsums[2 * j + 1]);
        acc = _mm256_fmadd_ps(_mm256_set1_ps(h2f_hw(b) * y.d), _mm256_cvtepi32_ps(sumi), acc);
        minus += h2f_hw(b + 2) * y.d * static_cast<float>(summ);
    }
    return hsum_ps(acc) - minus;
}

float dot_q5_k_avx(const uint8_t* row, const QVec& x) {
    const __m256i m4 = _mm256_set1_epi8(0x0F);
    const __m256i one = _mm256_set1_epi8(1);
    __m256 acc = _mm256_setzero_ps();
    float minus = 0;
    for (size_t i = 0; i < x.k.size(); i++) {
        const uint8_t* b = row + 176 * i;
        const BlockQ8K& y = x.k[i];
        uint8_t sc[8], mn[8];
        for (int j = 0; j < 8; j++) scale_min_k4(j, b + 4, sc[j], mn[j]);
        __m256i hv = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(b + 16));
        const uint8_t* ql = b + 48;
        __m256i sumi = _mm256_setzero_si256();
        for (int j = 0; j < 4; j++) {
            __m256i bits = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(ql + 32 * j));
            const __m128i sh_lo = _mm_cvtsi32_si128(2 * j), sh_hi = _mm_cvtsi32_si128(2 * j + 1);
            __m256i hlo = _mm256_slli_epi16(_mm256_and_si256(_mm256_srl_epi16(hv, sh_lo), one), 4);
            __m256i hhi = _mm256_slli_epi16(_mm256_and_si256(_mm256_srl_epi16(hv, sh_hi), one), 4);
            __m256i lo = _mm256_or_si256(_mm256_and_si256(bits, m4), hlo);
            __m256i hi = _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(bits, 4), m4), hhi);
            __m256i plo = _mm256_maddubs_epi16(lo, _mm256_loadu_si256(reinterpret_cast<const __m256i*>(y.qs + 64 * j)));
            __m256i phi = _mm256_maddubs_epi16(hi, _mm256_loadu_si256(reinterpret_cast<const __m256i*>(y.qs + 64 * j + 32)));
            sumi = _mm256_add_epi32(sumi, _mm256_madd_epi16(plo, _mm256_set1_epi16(sc[2 * j])));
            sumi = _mm256_add_epi32(sumi, _mm256_madd_epi16(phi, _mm256_set1_epi16(sc[2 * j + 1])));
        }
        int summ = 0;
        for (int j = 0; j < 8; j++) summ += mn[j] * (y.bsums[2 * j] + y.bsums[2 * j + 1]);
        acc = _mm256_fmadd_ps(_mm256_set1_ps(h2f_hw(b) * y.d), _mm256_cvtepi32_ps(sumi), acc);
        minus += h2f_hw(b + 2) * y.d * static_cast<float>(summ);
    }
    return hsum_ps(acc) - minus;
}

// Q3_K, AVX2. The weight is kept unsigned: (2 low bits) + 4 when the high bit is set, so it is
// 0..7 and multiplies the activation with the unsigned-by-signed instruction. The -4 that the
// plain version applies to every weight is removed afterwards with the activation's own
// per-16 sums (bsums), so the integer result is exactly the plain one.
inline int hsum_epi32(__m256i v) {
    __m128i lo = _mm256_castsi256_si128(v), hi = _mm256_extracti128_si256(v, 1);
    lo = _mm_add_epi32(lo, hi);
    lo = _mm_add_epi32(lo, _mm_shuffle_epi32(lo, 0x4E));
    lo = _mm_add_epi32(lo, _mm_shuffle_epi32(lo, 0xB1));
    return _mm_cvtsi128_si32(lo);
}

float dot_q3_k_avx(const uint8_t* row, const QVec& x) {
    const __m256i ones = _mm256_set1_epi16(1);
    const __m256i three = _mm256_set1_epi8(3);
    const __m256i four = _mm256_set1_epi8(4);
    const __m256i zero = _mm256_setzero_si256();
    float s = 0;
    for (size_t i = 0; i < x.k.size(); i++) {
        const uint8_t* b = row + 110 * i;
        const BlockQ8K& y = x.k[i];
        int8_t sc[16];
        q3k_scales(b, sc);
        const __m256i q_lo = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(b + 32));  // qs, 64 bytes
        const __m256i q_hi = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(b + 64));
        const __m256i hm = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(b));          // hmask, 32 bytes
        __m256i acc = _mm256_setzero_si256();
        for (int c = 0; c < 2; c++) {
            const __m256i qv = c == 0 ? q_lo : q_hi;
            for (int j = 0; j < 4; j++) {
                const uint8_t mbit = static_cast<uint8_t>(1u << (4 * c + j));
                const __m256i low = _mm256_and_si256(_mm256_srli_epi16(qv, 2 * j), three);
                const __m256i hb = _mm256_and_si256(hm, _mm256_set1_epi8(static_cast<char>(mbit)));
                const __m256i nz = _mm256_cmpeq_epi8(hb, zero);          // all ones where the high bit is clear
                const __m256i hi4 = _mm256_andnot_si256(nz, four);       // 4 where the high bit is set
                const __m256i wu = _mm256_or_si256(low, hi4);            // 0..7
                const __m256i act = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(y.qs + 128 * c + 32 * j));
                const __m256i p = _mm256_madd_epi16(_mm256_maddubs_epi16(wu, act), ones);  // 8 lanes, 4 values each
                const int g0 = 8 * c + 2 * j, g1 = g0 + 1;
                const __m256i scv = _mm256_setr_epi32(sc[g0], sc[g0], sc[g0], sc[g0], sc[g1], sc[g1], sc[g1], sc[g1]);
                acc = _mm256_add_epi32(acc, _mm256_mullo_epi32(p, scv));
            }
        }
        int corr = 0;
        for (int g = 0; g < 16; g++) corr += static_cast<int>(sc[g]) * static_cast<int>(y.bsums[g]);
        const int sumi = hsum_epi32(acc) - 4 * corr;
        s += h2f(b + 108) * y.d * static_cast<float>(sumi);
    }
    return s;
}

float dot_q6_k_avx(const uint8_t* row, const QVec& x) {
    const __m256i m4 = _mm256_set1_epi8(0x0F);
    const __m256i m3 = _mm256_set1_epi8(3);
    __m256 acc = _mm256_setzero_ps();
    for (size_t i = 0; i < x.k.size(); i++) {
        const uint8_t* b = row + 210 * i;
        const BlockQ8K& y = x.k[i];
        const int8_t* sc = reinterpret_cast<const int8_t*>(b + 192);
        __m256i sumi = _mm256_setzero_si256();
        int corr = 0;
        for (int h = 0; h < 2; h++) {
            const uint8_t* ql = b + 64 * h;
            const uint8_t* qh = b + 128 + 32 * h;
            const int8_t* s8 = sc + 8 * h;
            const int8_t* q8 = y.qs + 128 * h;
            __m256i l0 = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(ql));
            __m256i l1 = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(ql + 32));
            __m256i hh = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(qh));
            __m256i qa = _mm256_or_si256(_mm256_and_si256(l0, m4), _mm256_slli_epi16(_mm256_and_si256(hh, m3), 4));
            __m256i qb = _mm256_or_si256(_mm256_and_si256(l1, m4),
                                         _mm256_slli_epi16(_mm256_and_si256(_mm256_srli_epi16(hh, 2), m3), 4));
            __m256i qc = _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(l0, 4), m4),
                                         _mm256_slli_epi16(_mm256_and_si256(_mm256_srli_epi16(hh, 4), m3), 4));
            __m256i qd = _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(l1, 4), m4),
                                         _mm256_slli_epi16(_mm256_and_si256(_mm256_srli_epi16(hh, 6), m3), 4));
            const __m256i* qs[4] = {&qa, &qb, &qc, &qd};
            for (int k = 0; k < 4; k++) {
                __m256i p = _mm256_maddubs_epi16(*qs[k], _mm256_loadu_si256(reinterpret_cast<const __m256i*>(q8 + 32 * k)));
                __m256i s = _mm256_set_m128i(_mm_set1_epi16(s8[2 * k + 1]), _mm_set1_epi16(s8[2 * k]));
                sumi = _mm256_add_epi32(sumi, _mm256_madd_epi16(p, s));
            }
            for (int k = 0; k < 8; k++) corr += s8[k] * y.bsums[8 * h + k];
        }
        sumi = _mm256_sub_epi32(sumi, _mm256_setr_epi32(32 * corr, 0, 0, 0, 0, 0, 0, 0));
        acc = _mm256_fmadd_ps(_mm256_set1_ps(h2f_hw(b + 208) * y.d), _mm256_cvtepi32_ps(sumi), acc);
    }
    return hsum_ps(acc);
}
#endif

}  // namespace

float half_to_float(uint16_t h) { return halves().v[h]; }

uint16_t float_to_half(float f) {
    uint32_t x;
    std::memcpy(&x, &f, 4);
    uint32_t sign = (x >> 16) & 0x8000u;
    int32_t exp = static_cast<int32_t>((x >> 23) & 0xff) - 127 + 15;
    uint32_t man = x & 0x7fffffu;
    if (((x >> 23) & 0xff) == 0xff) return static_cast<uint16_t>(sign | 0x7c00u | (man ? 0x200u : 0));
    if (exp >= 31) return static_cast<uint16_t>(sign | 0x7c00u);
    if (exp <= 0) {
        if (exp < -10) return static_cast<uint16_t>(sign);
        man |= 0x800000u;
        uint32_t shift = static_cast<uint32_t>(14 - exp);
        uint32_t half = man >> shift;
        uint32_t rem = man & ((1u << shift) - 1);
        uint32_t mid = 1u << (shift - 1);
        if (rem > mid || (rem == mid && (half & 1))) half++;
        return static_cast<uint16_t>(sign | half);
    }
    uint32_t half = sign | static_cast<uint32_t>(exp) << 10 | man >> 13;
    uint32_t rem = man & 0x1fffu;
    if (rem > 0x1000u || (rem == 0x1000u && (half & 1))) half++;
    return static_cast<uint16_t>(half);
}

bool can_dot(GType t) {
    switch (t) {
        case GType::F32: case GType::F16: case GType::BF16: case GType::Q4_0: case GType::Q4_1:
        case GType::Q5_0: case GType::Q5_1: case GType::Q8_0: case GType::Q4_K: case GType::Q5_K:
        case GType::Q6_K: case GType::Q3_K:
            return true;
        default:
            return false;
    }
}

bool simd_enabled() {
#ifdef TIDE_AVX2
    return true;
#else
    return false;
#endif
}

void dequantize_row(GType t, const uint8_t* src, float* dst, int64_t n) {
    switch (t) {
        case GType::F32: std::memcpy(dst, src, static_cast<size_t>(n) * 4); return;
        case GType::F16: for (int64_t i = 0; i < n; i++) dst[i] = h2f(src + 2 * i); return;
        case GType::BF16: for (int64_t i = 0; i < n; i++) dst[i] = bf16_to_float(rd16(src + 2 * i)); return;
        default: break;
    }
    const size_t bs = type_block(t), bb = type_block_bytes(t);
    for (int64_t i = 0; i < n / static_cast<int64_t>(bs); i++) {
        const uint8_t* b = src + bb * static_cast<size_t>(i);
        float* y = dst + bs * static_cast<size_t>(i);
        switch (t) {
            case GType::Q4_0: deq_q4_0(b, y); break;
            case GType::Q4_1: deq_q4_1(b, y); break;
            case GType::Q5_0: deq_q5_0(b, y); break;
            case GType::Q5_1: deq_q5_1(b, y); break;
            case GType::Q8_0: deq_q8_0(b, y); break;
            case GType::Q4_K: deq_q4_k(b, y); break;
            case GType::Q5_K: deq_q5_k(b, y); break;
            case GType::Q6_K: deq_q6_k(b, y); break;
            case GType::Q3_K: deq_q3_k(b, y); break;
            default: std::fill(y, y + bs, 0.0f); break;
        }
    }
}

void QVec::set(const float* x, int64_t len) {
    n = len;
    f = x;
    k.clear();
    b.clear();
    if (len % 32 == 0) {
        b.resize(static_cast<size_t>(len / 32));
        for (size_t i = 0; i < b.size(); i++) {
            const float* v = x + 32 * i;
            float amax = 0;
            for (int j = 0; j < 32; j++) amax = std::max(amax, std::fabs(v[j]));
            float d = amax / 127.0f, id = d > 0 ? 1.0f / d : 0.0f;
            int sum = 0;
            for (int j = 0; j < 32; j++) {
                int q = static_cast<int>(std::lround(v[j] * id));
                q = std::min(127, std::max(-127, q));
                b[i].qs[j] = static_cast<int8_t>(q);
                sum += q;
            }
            b[i].d = d;
            b[i].s = d * static_cast<float>(sum);
        }
    }
    if (len % 256 == 0) {
        k.resize(static_cast<size_t>(len / 256));
        for (size_t i = 0; i < k.size(); i++) {
            const float* v = x + 256 * i;
            float amax = 0;
            for (int j = 0; j < 256; j++) amax = std::max(amax, std::fabs(v[j]));
            float d = amax / 127.0f, id = d > 0 ? 1.0f / d : 0.0f;
            for (int g = 0; g < 16; g++) {
                int sum = 0;
                for (int j = 0; j < 16; j++) {
                    int q = static_cast<int>(std::lround(v[16 * g + j] * id));
                    q = std::min(127, std::max(-127, q));
                    k[i].qs[16 * g + j] = static_cast<int8_t>(q);
                    sum += q;
                }
                k[i].bsums[g] = static_cast<int16_t>(sum);
            }
            k[i].d = d;
        }
    }
}

float vec_dot_ref(GType t, const uint8_t* row, const QVec& x) {
    switch (t) {
        case GType::F32: return dot_f32_ref(row, x.f, x.n);
        case GType::F16: return dot_f16_ref(row, x.f, x.n);
        case GType::BF16: return dot_bf16_ref(row, x.f, x.n);
        case GType::Q4_0: return dot_q4_0_ref(row, x);
        case GType::Q4_1: return dot_q4_1_ref(row, x);
        case GType::Q5_0: return dot_q5_0_ref(row, x);
        case GType::Q5_1: return dot_q5_1_ref(row, x);
        case GType::Q8_0: return dot_q8_0_ref(row, x);
        case GType::Q4_K: return dot_q4_k_ref(row, x);
        case GType::Q5_K: return dot_q5_k_ref(row, x);
        case GType::Q6_K: return dot_q6_k_ref(row, x);
        case GType::Q3_K: return dot_q3_k_ref(row, x);
        default: return 0;
    }
}

float vec_dot(GType t, const uint8_t* row, const QVec& x) {
#ifdef TIDE_AVX2
    switch (t) {
        case GType::F32: return dot_f32_avx(row, x.f, x.n);
        case GType::F16: return dot_f16_avx(row, x.f, x.n);
        case GType::BF16: return dot_bf16_avx(row, x.f, x.n);
        case GType::Q4_0: return dot_q4_0_avx(row, x);
        case GType::Q8_0: return dot_q8_0_avx(row, x);
        case GType::Q4_K: return dot_q4_k_avx(row, x);
        case GType::Q5_K: return dot_q5_k_avx(row, x);
        case GType::Q6_K: return dot_q6_k_avx(row, x);
        case GType::Q3_K: return dot_q3_k_avx(row, x);
        default: break;
    }
#endif
    return vec_dot_ref(t, row, x);
}

float dot_f16(const uint16_t* a, const float* b, int64_t n) {
#ifdef TIDE_AVX2
    return dot_f16_avx(reinterpret_cast<const uint8_t*>(a), b, n);
#else
    return dot_f16_ref(reinterpret_cast<const uint8_t*>(a), b, n);
#endif
}

void axpy_f16(float a, const uint16_t* x, float* y, int64_t n) {
    int64_t i = 0;
#ifdef TIDE_AVX2
    const __m256 av = _mm256_set1_ps(a);
    for (; i + 8 <= n; i += 8) {
        __m256 xv = _mm256_cvtph_ps(_mm_loadu_si128(reinterpret_cast<const __m128i*>(x + i)));
        _mm256_storeu_ps(y + i, _mm256_fmadd_ps(av, xv, _mm256_loadu_ps(y + i)));
    }
#endif
    for (; i < n; i++) y[i] += a * half_to_float(x[i]);
}

void to_f16(const float* x, uint16_t* y, int64_t n) {
    int64_t i = 0;
#ifdef TIDE_AVX2
    for (; i + 8 <= n; i += 8) {
        _mm_storeu_si128(reinterpret_cast<__m128i*>(y + i), _mm256_cvtps_ph(_mm256_loadu_ps(x + i), _MM_FROUND_TO_NEAREST_INT));
    }
#endif
    for (; i < n; i++) y[i] = float_to_half(x[i]);
}

}  // namespace tide
