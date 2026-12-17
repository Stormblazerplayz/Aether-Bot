// Holds the fast dot products to the plain ones, and the plain ones to dequantise-then-multiply.
#include <cmath>
#include <cstdio>
#include <random>
#include <vector>

#include "quant.h"

using namespace tide;

static int failures = 0;
#define CHECK(c, ...) do { if (!(c)) { failures++; std::printf("FAIL " __VA_ARGS__); std::printf("\n"); } } while (0)

// A block of random bytes with sane fp16 scales, so no value is NaN or infinite.
static std::vector<uint8_t> random_row(GType t, int64_t n, std::mt19937& rng) {
    std::vector<uint8_t> row(row_bytes(t, n));
    for (auto& b : row) b = static_cast<uint8_t>(rng() & 0xff);
    std::uniform_real_distribution<float> u(0.001f, 0.05f);
    size_t bb = type_block_bytes(t), nb = row.size() / bb;
    auto put = [&](size_t off, float v) { uint16_t h = float_to_half(v); std::memcpy(&row[off], &h, 2); };
    for (size_t i = 0; i < nb; i++) {
        size_t o = i * bb;
        switch (t) {
            case GType::F16: case GType::BF16: case GType::F32: break;
            case GType::Q4_0: case GType::Q5_0: case GType::Q8_0: put(o, u(rng)); break;
            case GType::Q4_1: case GType::Q5_1: put(o, u(rng)); put(o + 2, -u(rng)); break;
            case GType::Q4_K: case GType::Q5_K: put(o, u(rng)); put(o + 2, u(rng)); break;
            case GType::Q6_K: put(o + 208, u(rng)); break;
            case GType::Q3_K: put(o + 108, u(rng)); break;
            default: break;
        }
    }
    if (t == GType::F32) { std::normal_distribution<float> g; for (int64_t i = 0; i < n; i++) { float v = g(rng); std::memcpy(&row[4*i], &v, 4); } }
    if (t == GType::F16) { std::normal_distribution<float> g; for (int64_t i = 0; i < n; i++) { uint16_t h = float_to_half(g(rng)); std::memcpy(&row[2*i], &h, 2); } }
    if (t == GType::BF16) { std::normal_distribution<float> g; for (int64_t i = 0; i < n; i++) { float v = g(rng); uint32_t u32; std::memcpy(&u32, &v, 4); uint16_t h = u32 >> 16; std::memcpy(&row[2*i], &h, 2); } }
    return row;
}

// An independent transcription of ggml's reference Q3_K dequantiser (dequantize_row_q3_K),
// kept apart from quant.cpp so a mistake in the unpacking there cannot pass both sides.
static void ggml_q3k_ref(const uint8_t* x, float* y) {
    const uint32_t kmask1 = 0x03030303, kmask2 = 0x0f0f0f0f;
    const uint8_t* q = x + 32;
    const uint8_t* hm = x;
    uint32_t aux[4];
    std::memcpy(aux, x + 96, 12);
    float d_all;
    uint16_t hb; std::memcpy(&hb, x + 108, 2); d_all = half_to_float(hb);
    const int8_t* scales = reinterpret_cast<const int8_t*>(aux);
    uint32_t tmp = aux[2];
    aux[2] = ((aux[0] >> 4) & kmask2) | (((tmp >> 4) & kmask1) << 4);
    aux[3] = ((aux[1] >> 4) & kmask2) | (((tmp >> 6) & kmask1) << 4);
    aux[0] = (aux[0] & kmask2) | (((tmp >> 0) & kmask1) << 4);
    aux[1] = (aux[1] & kmask2) | (((tmp >> 2) & kmask1) << 4);
    uint8_t m = 1;
    int is = 0;
    for (int n = 0; n < 256; n += 128) {
        int shift = 0;
        for (int j = 0; j < 4; ++j) {
            float dl = d_all * static_cast<float>(scales[is++] - 32);
            for (int l = 0; l < 16; ++l)
                *y++ = dl * static_cast<float>(static_cast<int8_t>((q[l] >> shift) & 3) - ((hm[l] & m) ? 0 : 4));
            dl = d_all * static_cast<float>(scales[is++] - 32);
            for (int l = 0; l < 16; ++l)
                *y++ = dl * static_cast<float>(static_cast<int8_t>((q[l + 16] >> shift) & 3) - ((hm[l + 16] & m) ? 0 : 4));
            shift += 2;
            m <<= 1;
        }
        q += 32;
    }
}

int main() {
    // Exact values first: fp16 conversions.
    CHECK(half_to_float(0x3c00) == 1.0f, "half 1.0");
    CHECK(half_to_float(0xc000) == -2.0f, "half -2.0");
    CHECK(half_to_float(0x0001) == std::ldexp(1.0f, -24), "smallest subnormal");
    CHECK(half_to_float(0x7bff) == 65504.0f, "largest half");
    CHECK(float_to_half(1.0f) == 0x3c00, "to half 1.0");
    CHECK(float_to_half(65504.0f) == 0x7bff, "to half max");
    CHECK(float_to_half(1e6f) == 0x7c00, "to half overflow is inf");
    CHECK(float_to_half(std::ldexp(1.0f, -24)) == 0x0001, "to half subnormal");
    for (uint32_t h = 0; h < 0x7c00; h++) {
        if (float_to_half(half_to_float(static_cast<uint16_t>(h))) != h) { CHECK(false, "half round trip %u", h); break; }
    }

    // A Q8_0 block by hand: d = 0.5, values 0..31 minus 16, against x = 1..32.
    {
        std::vector<uint8_t> blk(34);
        uint16_t d = float_to_half(0.5f); std::memcpy(blk.data(), &d, 2);
        for (int j = 0; j < 32; j++) blk[2 + j] = static_cast<uint8_t>(static_cast<int8_t>(j - 16));
        std::vector<float> deq(32);
        dequantize_row(GType::Q8_0, blk.data(), deq.data(), 32);
        CHECK(deq[0] == -8.0f && deq[31] == 7.5f, "q8_0 dequant %g %g", deq[0], deq[31]);
    }

    // Q3_K: the fast unpacking against the ggml transcription, bit for bit, on random blocks.
    {
        std::mt19937 r3(99);
        int bad = 0;
        for (int trial = 0; trial < 200; trial++) {
            std::vector<uint8_t> blk(110);
            for (auto& b : blk) b = static_cast<uint8_t>(r3() & 0xff);
            uint16_t dh = float_to_half(0.0123f); std::memcpy(&blk[108], &dh, 2);
            std::vector<float> a(256), b2(256);
            dequantize_row(GType::Q3_K, blk.data(), a.data(), 256);
            ggml_q3k_ref(blk.data(), b2.data());
            for (int i = 0; i < 256; i++) if (a[i] != b2[i]) { bad++; break; }
        }
        CHECK(bad == 0, "q3_k unpack differs from ggml transcription in %d of 200 blocks", bad);
        std::printf("q3_k unpack vs ggml transcription: %d of 200 blocks differ\n", bad);
    }

    std::mt19937 rng(1234);
    const GType types[] = {GType::F32, GType::F16, GType::BF16, GType::Q4_0, GType::Q4_1, GType::Q5_0,
                           GType::Q5_1, GType::Q8_0, GType::Q4_K, GType::Q5_K, GType::Q6_K, GType::Q3_K};
    const int64_t n = 2048;
    std::normal_distribution<float> g(0.0f, 1.0f);
    for (GType t : types) {
        double worst_fast = 0, worst_ref = 0;
        for (int trial = 0; trial < 50; trial++) {
            std::vector<uint8_t> row = random_row(t, n, rng);
            std::vector<float> x(n);
            for (float& v : x) v = g(rng);
            QVec q; q.set(x.data(), n);
            std::vector<float> w(n);
            dequantize_row(t, row.data(), w.data(), n);
            double exact = 0, mag = 0;
            for (int64_t i = 0; i < n; i++) { exact += static_cast<double>(w[i]) * x[i]; mag += std::fabs(w[i] * x[i]); }
            float r = vec_dot_ref(t, row.data(), q);
            float f = vec_dot(t, row.data(), q);
            // The plain version differs from the exact float product only by 8-bit activation rounding.
            worst_ref = std::max(worst_ref, std::fabs(r - exact) / (mag + 1e-9));
            // The fast version adds only float summation order on top of the plain one.
            worst_fast = std::max(worst_fast, std::fabs(f - r) / (mag + 1e-9));
        }
        bool quant = !(t == GType::F32 || t == GType::F16 || t == GType::BF16);
        CHECK(worst_ref < (quant ? 0.01 : 1e-6), "%s plain vs exact: %g", type_name(t), worst_ref);
        CHECK(worst_fast < 1e-5, "%s fast vs plain: %g", type_name(t), worst_fast);
        std::printf("%-5s plain-vs-exact %.2e  fast-vs-plain %.2e\n", type_name(t), worst_ref, worst_fast);
    }
    std::printf("simd: %s\n", simd_enabled() ? "AVX2" : "none");
    if (failures) { std::printf("%d FAILED\n", failures); return 1; }
    std::printf("QUANT OK\n");
    return 0;
}
