// Tests the GGUF header reader on files built in memory. Runs on any system: no Windows code.
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>

#include "gguf_types.h"

using namespace aether;

static int g_checks = 0;
static int g_failed = 0;

#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

namespace {

struct Builder {
    std::string bytes;
    void raw(const void* p, size_t n) { bytes.append(static_cast<const char*>(p), n); }
    template <typename T>
    void put(T v) { raw(&v, sizeof(T)); }
    void str(const std::string& s) {
        put<uint64_t>(s.size());
        bytes += s;
    }
};

// A GGUF v3 header: a few key/value pairs of each kind, then one tensor per type given.
std::string make_gguf(const std::vector<uint32_t>& tensor_types, bool damaged_array = false,
                      const std::string& arch = "llama") {
    Builder b;
    b.raw("GGUF", 4);
    b.put<uint32_t>(3);
    b.put<uint64_t>(tensor_types.size());
    b.put<uint64_t>(4);
    b.str("general.architecture");
    b.put<uint32_t>(8);
    b.str(arch);
    b.str("general.file_type");
    b.put<uint32_t>(4);
    b.put<uint32_t>(7);
    b.str("tokenizer.ggml.tokens");  // an array of strings, like a vocabulary
    b.put<uint32_t>(9);
    b.put<uint32_t>(8);
    b.put<uint64_t>(3);
    b.str("<s>");
    b.str("a");
    b.str("b");
    b.str("tokenizer.ggml.scores");  // an array of floats
    b.put<uint32_t>(9);
    b.put<uint32_t>(6);
    b.put<uint64_t>(damaged_array ? 1000000ull : 2);
    b.put<float>(0.5f);
    b.put<float>(1.5f);
    int i = 0;
    for (uint32_t t : tensor_types) {
        b.str("blk." + std::to_string(i++) + ".weight");
        b.put<uint32_t>(2);
        b.put<uint64_t>(32);
        b.put<uint64_t>(4);
        b.put<uint32_t>(t);
        b.put<uint64_t>(0);
    }
    return b.bytes;
}

GgufHeader parse(const std::string& bytes) {
    std::istringstream in(bytes, std::ios::binary);
    return read_gguf_header(in);
}

}  // namespace

int main() {
    // The formats Tide reads, and the ones it does not.
    CHECK(tide_reads_tensor_type(0));    // F32
    CHECK(tide_reads_tensor_type(12));   // Q4_K
    CHECK(tide_reads_tensor_type(30));   // BF16
    CHECK(!tide_reads_tensor_type(23));  // IQ4_XS, the one a Q2_K_XL file uses for its embeddings
    CHECK(!tide_reads_tensor_type(16));  // IQ2_XXS

    // A header with only readable formats reads back in full.
    GgufHeader ok = parse(make_gguf({0, 12, 14}));
    CHECK(ok.ok);
    CHECK(ok.types.size() == 3);
    CHECK(ok.arch == "llama");
    CHECK(ok.types.size() == 3 && ok.types[0] == 0 && ok.types[1] == 12 && ok.types[2] == 14);

    // A file with one format Tide does not read is reported by that format.
    GgufHeader mixed = parse(make_gguf({12, 23, 12}));
    CHECK(mixed.ok);
    bool found23 = false;
    for (uint32_t t : mixed.types) found23 = found23 || !tide_reads_tensor_type(t);
    CHECK(found23);
    CHECK(mixed.types.size() == 3 && mixed.types[1] == 23);

    // Not a GGUF file, a cut-off file and a damaged table are each refused with a reason.
    CHECK(!parse("nope, not a model").ok);
    std::string whole = make_gguf({0});
    CHECK(!parse(whole.substr(0, 20)).ok);
    CHECK(!parse(make_gguf({0}, true)).ok);

    // The file-level check reads a real file from disk and says which format blocks it.
    namespace fs = std::filesystem;
    fs::path dir = fs::temp_directory_path() / "aether-gguf-test";
    fs::create_directories(dir);
    fs::path good = dir / "good.gguf";
    fs::path blocked = dir / "blocked.gguf";
    { std::ofstream f(good, std::ios::binary); f << make_gguf({0, 12}); }
    { std::ofstream f(blocked, std::ios::binary); f << make_gguf({12, 23}); }
    CHECK(!unreadable_tensor_type(good).has_value());
    CHECK(unreadable_tensor_type(blocked).has_value() && *unreadable_tensor_type(blocked) == 23);
    CHECK(!unreadable_tensor_type(dir / "missing.gguf").has_value() ||
          *unreadable_tensor_type(dir / "missing.gguf") == kHeaderDamaged);
    // A model kind Tide does not run (Inkling's) is blocked before its number formats are looked at.
    fs::path inkling = dir / "inkling.gguf";
    { std::ofstream f(inkling, std::ios::binary); f << make_gguf({0, 12}, false, "inkling2_loop"); }
    CHECK(unreadable_tensor_type(inkling).has_value() && *unreadable_tensor_type(inkling) == kUnsupportedArch);
    CHECK(gguf_architecture(inkling) == "inkling2_loop");
    CHECK(gguf_architecture(good) == "llama");
    CHECK(tide_runs_architecture("qwen3moe") && !tide_runs_architecture("inkling2_loop") && !tide_runs_architecture(""));
    std::error_code ec;
    fs::remove_all(dir, ec);

    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
