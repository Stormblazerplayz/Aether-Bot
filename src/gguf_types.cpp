#include "gguf_types.h"

#include <algorithm>
#include <fstream>
#include <iterator>
#include <limits>
#include <map>
#include <mutex>
#include <system_error>
#include <tuple>

namespace aether {

namespace {

// The GGUF value types, as the format numbers them.
enum ValueType : uint32_t {
    kUint8 = 0, kInt8 = 1, kUint16 = 2, kInt16 = 3, kUint32 = 4, kInt32 = 5, kFloat32 = 6, kBool = 7,
    kString = 8, kArray = 9, kUint64 = 10, kInt64 = 11, kFloat64 = 12,
};

constexpr uint64_t kMaxName = 1u << 20;  // a key or tensor name longer than this is not a real file
constexpr uint64_t kMaxDims = 8;

bool read_bytes(std::istream& in, void* out, size_t n) {
    in.read(static_cast<char*>(out), static_cast<std::streamsize>(n));
    return static_cast<size_t>(in.gcount()) == n;
}

template <typename T>
bool read_value(std::istream& in, T& out) {
    return read_bytes(in, &out, sizeof(T));
}

bool skip_bytes(std::istream& in, uint64_t n) {
    if (n > static_cast<uint64_t>(std::numeric_limits<std::streamoff>::max())) return false;
    in.seekg(static_cast<std::streamoff>(n), std::ios::cur);
    return static_cast<bool>(in);
}

bool skip_string(std::istream& in) {
    uint64_t len = 0;
    return read_value(in, len) && len <= kMaxName && skip_bytes(in, len);
}

// Size in bytes of a fixed-size value type, or 0 when the type is not fixed-size.
size_t fixed_size(uint32_t type) {
    switch (type) {
        case kUint8: case kInt8: case kBool: return 1;
        case kUint16: case kInt16: return 2;
        case kUint32: case kInt32: case kFloat32: return 4;
        case kUint64: case kInt64: case kFloat64: return 8;
        default: return 0;
    }
}

// Skips one value of the given type. depth stops a damaged file from nesting arrays forever.
bool skip_value(std::istream& in, uint32_t type, int depth) {
    if (type == kString) return skip_string(in);
    if (type == kArray) {
        if (depth > 4) return false;
        uint32_t elem = 0;
        uint64_t count = 0;
        if (!read_value(in, elem) || !read_value(in, count)) return false;
        if (elem == kArray) {
            for (uint64_t i = 0; i < count; i++) {
                if (!skip_value(in, elem, depth + 1)) return false;
            }
            return true;
        }
        if (elem == kString) {
            for (uint64_t i = 0; i < count; i++) {
                if (!skip_string(in)) return false;
            }
            return true;
        }
        const size_t size = fixed_size(elem);
        if (size == 0) return false;
        if (count > std::numeric_limits<uint64_t>::max() / size) return false;
        return skip_bytes(in, count * size);
    }
    const size_t size = fixed_size(type);
    return size != 0 && skip_bytes(in, size);
}

}  // namespace

bool tide_reads_tensor_type(uint32_t type) {
    // F32, F16, Q4_0, Q4_1, Q5_0, Q5_1, Q8_0, Q2_K, Q3_K, Q4_K, Q5_K, Q6_K, Q8_K, BF16
    static const uint32_t kReadable[] = {0, 1, 2, 3, 6, 7, 8, 10, 11, 12, 13, 14, 15, 30};
    return std::find(std::begin(kReadable), std::end(kReadable), type) != std::end(kReadable);
}

GgufHeader read_gguf_header(std::istream& in) {
    GgufHeader out;
    char magic[4] = {};
    uint32_t version = 0;
    uint64_t tensors = 0;
    uint64_t kvs = 0;
    if (!read_bytes(in, magic, 4) || std::string(magic, 4) != "GGUF") {
        out.error = "not a GGUF file";
        return out;
    }
    if (!read_value(in, version) || version < 2 || version > 3) {
        out.error = "unknown GGUF version";
        return out;
    }
    if (!read_value(in, tensors) || !read_value(in, kvs)) {
        out.error = "the file header is cut short";
        return out;
    }
    for (uint64_t i = 0; i < kvs; i++) {
        uint32_t type = 0;
        uint64_t key_len = 0;
        std::string key;
        if (!read_value(in, key_len) || key_len > kMaxName) {
            out.error = "the file's key/value table is damaged";
            return out;
        }
        if (key_len == 20) {  // "general.architecture"
            key.resize(20);
            if (!read_bytes(in, key.data(), 20)) {
                out.error = "the file's key/value table is damaged";
                return out;
            }
        } else if (!skip_bytes(in, key_len)) {
            out.error = "the file's key/value table is damaged";
            return out;
        }
        if (!read_value(in, type)) {
            out.error = "the file's key/value table is damaged";
            return out;
        }
        if (key == "general.architecture" && type == kString) {
            uint64_t len = 0;
            if (!read_value(in, len) || len > 256) {
                out.error = "the file's key/value table is damaged";
                return out;
            }
            out.arch.resize(static_cast<size_t>(len));
            if (len && !read_bytes(in, out.arch.data(), static_cast<size_t>(len))) {
                out.error = "the file's key/value table is damaged";
                return out;
            }
            continue;
        }
        if (!skip_value(in, type, 0)) {
            out.error = "the file's key/value table is damaged";
            return out;
        }
    }
    for (uint64_t i = 0; i < tensors; i++) {
        uint64_t name_len = 0;
        if (!read_value(in, name_len) || name_len > kMaxName || !skip_bytes(in, name_len)) {
            out.error = "the file's tensor list is damaged";
            return out;
        }
        uint32_t dims = 0;
        if (!read_value(in, dims) || dims == 0 || dims > kMaxDims || !skip_bytes(in, 8ull * dims)) {
            out.error = "the file's tensor list is damaged";
            return out;
        }
        uint32_t type = 0;
        uint64_t offset = 0;
        if (!read_value(in, type) || !read_value(in, offset)) {
            out.error = "the file's tensor list is cut short";
            return out;
        }
        out.types.push_back(type);
    }
    out.ok = true;
    return out;
}

bool tide_runs_architecture(const std::string& arch) {
    return arch == "llama" || arch == "qwen2" || arch == "qwen3" || arch == "qwen2moe" || arch == "qwen3moe";
}

namespace {

struct Inspected {
    std::optional<uint32_t> bad;
    std::string arch;
};

Inspected inspect(const std::filesystem::path& file) {
    using Key = std::tuple<std::string, uintmax_t, long long>;
    static std::mutex lock;
    static std::map<Key, Inspected> cache;

    std::error_code size_ec;
    std::error_code time_ec;
    const uintmax_t size = std::filesystem::file_size(file, size_ec);
    const auto stamp = std::filesystem::last_write_time(file, time_ec);
    const Key key{file.u8string(), size_ec ? 0 : size,
                  time_ec ? 0LL : static_cast<long long>(stamp.time_since_epoch().count())};
    {
        std::lock_guard<std::mutex> guard(lock);
        auto found = cache.find(key);
        if (found != cache.end()) return found->second;
    }

    Inspected answer;
    std::ifstream in(file, std::ios::binary);
    if (!in) {
        answer.bad = kHeaderDamaged;
    } else {
        GgufHeader header = read_gguf_header(in);
        answer.arch = header.arch;
        if (!header.ok) {
            answer.bad = kHeaderDamaged;
        } else if (!tide_runs_architecture(header.arch)) {
            answer.bad = kUnsupportedArch;
        } else {
            for (uint32_t t : header.types) {
                if (!tide_reads_tensor_type(t)) {
                    answer.bad = t;
                    break;
                }
            }
        }
    }
    std::lock_guard<std::mutex> guard(lock);
    cache[key] = answer;
    return answer;
}

}  // namespace

std::optional<uint32_t> unreadable_tensor_type(const std::filesystem::path& file) { return inspect(file).bad; }

std::string gguf_architecture(const std::filesystem::path& file) { return inspect(file).arch; }

}  // namespace aether
