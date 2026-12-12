#include "gguf.h"

#include <cstring>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace tide {

namespace {

struct TypeInfo {
    GType t;
    const char* name;
    size_t block;
    size_t bytes;
};

const TypeInfo kTypes[] = {
    {GType::F32, "F32", 1, 4},       {GType::F16, "F16", 1, 2},         {GType::BF16, "BF16", 1, 2},
    {GType::Q4_0, "Q4_0", 32, 18},   {GType::Q4_1, "Q4_1", 32, 20},     {GType::Q5_0, "Q5_0", 32, 22},
    {GType::Q5_1, "Q5_1", 32, 24},   {GType::Q8_0, "Q8_0", 32, 34},     {GType::Q2_K, "Q2_K", 256, 84},
    {GType::Q3_K, "Q3_K", 256, 110}, {GType::Q4_K, "Q4_K", 256, 144},   {GType::Q5_K, "Q5_K", 256, 176},
    {GType::Q6_K, "Q6_K", 256, 210}, {GType::Q8_K, "Q8_K", 256, 292},
};

const TypeInfo* info(GType t) {
    for (const TypeInfo& i : kTypes) {
        if (i.t == t) return &i;
    }
    return nullptr;
}

// A bounds-checked reader over the header. Every read says whether it fitted.
struct Reader {
    const uint8_t* p;
    size_t size;
    size_t pos = 0;
    bool ok = true;

    bool need(size_t n) {
        if (!ok || n > size - pos) {
            ok = false;
            return false;
        }
        return true;
    }
    template <typename T>
    T get() {
        T v{};
        if (need(sizeof(T))) {
            std::memcpy(&v, p + pos, sizeof(T));
            pos += sizeof(T);
        }
        return v;
    }
    std::string str() {
        uint64_t n = get<uint64_t>();
        if (!need(n)) return {};
        std::string s(reinterpret_cast<const char*>(p + pos), static_cast<size_t>(n));
        pos += static_cast<size_t>(n);
        return s;
    }
};

bool read_value(Reader& r, uint32_t type, Meta& out, int depth) {
    switch (type) {
        case 0: out.kind = Meta::Int; out.i = r.get<uint8_t>(); break;
        case 1: out.kind = Meta::Int; out.i = r.get<int8_t>(); break;
        case 2: out.kind = Meta::Int; out.i = r.get<uint16_t>(); break;
        case 3: out.kind = Meta::Int; out.i = r.get<int16_t>(); break;
        case 4: out.kind = Meta::Int; out.i = r.get<uint32_t>(); break;
        case 5: out.kind = Meta::Int; out.i = r.get<int32_t>(); break;
        case 6: out.kind = Meta::Float; out.f = r.get<float>(); break;
        case 7: out.kind = Meta::Bool; out.b = r.get<uint8_t>() != 0; break;
        case 8: out.kind = Meta::Str; out.s = r.str(); break;
        case 10: out.kind = Meta::Int; out.i = static_cast<int64_t>(r.get<uint64_t>()); break;
        case 11: out.kind = Meta::Int; out.i = r.get<int64_t>(); break;
        case 12: out.kind = Meta::Float; out.f = r.get<double>(); break;
        case 9: {
            if (depth > 2) return false;
            uint32_t item = r.get<uint32_t>();
            uint64_t n = r.get<uint64_t>();
            // Every item takes at least one byte, so a count larger than the file is a lie.
            if (!r.ok || n > r.size - r.pos) return false;
            out.kind = Meta::Arr;
            out.arr.resize(static_cast<size_t>(n));
            for (Meta& m : out.arr) {
                if (!read_value(r, item, m, depth + 1)) return false;
            }
            break;
        }
        default: return false;
    }
    if (out.kind == Meta::Int) out.f = static_cast<double>(out.i);
    if (out.kind == Meta::Float) out.i = static_cast<int64_t>(out.f);
    return r.ok;
}

}  // namespace

const char* type_name(GType t) {
    const TypeInfo* i = info(t);
    return i ? i->name : "unknown";
}
bool type_known(uint32_t t) { return info(static_cast<GType>(t)) != nullptr; }
size_t type_block(GType t) { return info(t)->block; }
size_t type_block_bytes(GType t) { return info(t)->bytes; }
size_t row_bytes(GType t, int64_t n) {
    const TypeInfo* i = info(t);
    return static_cast<size_t>(n) / i->block * i->bytes;
}

MappedFile::~MappedFile() {
#ifdef _WIN32
    if (data_) UnmapViewOfFile(data_);
    if (mapping_) CloseHandle(mapping_);
    if (file_ && file_ != INVALID_HANDLE_VALUE) CloseHandle(file_);
#else
    if (data_) munmap(data_, size_);
    if (fd_ >= 0) close(fd_);
#endif
}

bool MappedFile::open(const std::string& path, std::string& error) {
#ifdef _WIN32
    int wn = MultiByteToWideChar(CP_UTF8, 0, path.c_str(), -1, nullptr, 0);
    std::wstring wpath(wn > 0 ? wn - 1 : 0, L'\0');
    if (wn > 0) MultiByteToWideChar(CP_UTF8, 0, path.c_str(), -1, wpath.data(), wn);
    file_ = CreateFileW(wpath.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_RANDOM_ACCESS, nullptr);
    if (file_ == INVALID_HANDLE_VALUE) {
        error = "cannot open the model file";
        return false;
    }
    LARGE_INTEGER size{};
    if (!GetFileSizeEx(file_, &size) || size.QuadPart == 0) {
        error = "the model file is empty";
        return false;
    }
    size_ = static_cast<size_t>(size.QuadPart);
    mapping_ = CreateFileMappingW(file_, nullptr, PAGE_READONLY, 0, 0, nullptr);
    if (!mapping_) {
        error = "cannot map the model file";
        return false;
    }
    data_ = static_cast<uint8_t*>(MapViewOfFile(mapping_, FILE_MAP_READ, 0, 0, 0));
    if (!data_) {
        error = "cannot map the model file";
        return false;
    }
#else
    fd_ = ::open(path.c_str(), O_RDONLY);
    if (fd_ < 0) {
        error = "cannot open the model file";
        return false;
    }
    struct stat st {};
    if (fstat(fd_, &st) != 0 || st.st_size == 0) {
        error = "the model file is empty";
        return false;
    }
    size_ = static_cast<size_t>(st.st_size);
    void* p = mmap(nullptr, size_, PROT_READ, MAP_SHARED, fd_, 0);
    if (p == MAP_FAILED) {
        error = "cannot map the model file";
        return false;
    }
    data_ = static_cast<uint8_t*>(p);
    // Tide decides what to read ahead (see Residency). The kernel's own read-ahead would
    // pull in neighbouring experts that the router did not pick.
    madvise(data_, size_, MADV_RANDOM);
#endif
    return true;
}

bool Gguf::open(const std::string& path, std::string& error) {
    if (!file_.open(path, error)) return false;
    Reader r{file_.data(), file_.size()};
    uint32_t magic = r.get<uint32_t>();
    if (!r.ok || magic != 0x46554747u) {
        error = "not a GGUF model file";
        return false;
    }
    version_ = r.get<uint32_t>();
    if (version_ < 2 || version_ > 3) {
        error = "GGUF version " + std::to_string(version_) + " is not supported";
        return false;
    }
    uint64_t n_tensors = r.get<uint64_t>();
    uint64_t n_kv = r.get<uint64_t>();
    if (!r.ok || n_tensors > 1000000 || n_kv > 1000000) {
        error = "the model file header is damaged";
        return false;
    }
    for (uint64_t k = 0; k < n_kv; k++) {
        std::string key = r.str();
        uint32_t type = r.get<uint32_t>();
        Meta m;
        if (!r.ok || !read_value(r, type, m, 0)) {
            error = "the model file's settings are damaged (at " + key + ")";
            return false;
        }
        meta_[key] = std::move(m);
    }
    struct Raw {
        uint64_t offset;
    };
    std::vector<Raw> raw;
    for (uint64_t t = 0; t < n_tensors; t++) {
        Tensor ten;
        ten.name = r.str();
        uint32_t nd = r.get<uint32_t>();
        if (!r.ok || nd == 0 || nd > 4) {
            error = "the model file's tensor list is damaged";
            return false;
        }
        ten.n_dims = static_cast<int>(nd);
        for (uint32_t d = 0; d < nd; d++) {
            uint64_t v = r.get<uint64_t>();
            if (v == 0 || v > (1ull << 40)) {
                error = "tensor " + ten.name + " has a bad shape";
                return false;
            }
            ten.ne[d] = static_cast<int64_t>(v);
        }
        uint32_t type = r.get<uint32_t>();
        uint64_t offset = r.get<uint64_t>();
        if (!r.ok) {
            error = "the model file's tensor list is cut short";
            return false;
        }
        if (!type_known(type)) {
            error = "tensor " + ten.name + " uses quantisation type " + std::to_string(type) +
                    ", which Tide does not read yet";
            return false;
        }
        ten.type = static_cast<GType>(type);
        if (ten.ne[0] % static_cast<int64_t>(type_block(ten.type)) != 0) {
            error = "tensor " + ten.name + " has a row that does not fill whole blocks";
            return false;
        }
        ten.bytes = row_bytes(ten.type, ten.ne[0]) * static_cast<size_t>(ten.rows());
        tensors_.push_back(std::move(ten));
        raw.push_back({offset});
    }
    uint64_t align = static_cast<uint64_t>(get_int("general.alignment", 32));
    if (align == 0 || (align & (align - 1)) != 0) {
        error = "the model file's alignment is not a power of two";
        return false;
    }
    uint64_t start = (r.pos + align - 1) / align * align;
    for (size_t t = 0; t < tensors_.size(); t++) {
        uint64_t off = start + raw[t].offset;
        if (off > file_.size() || tensors_[t].bytes > file_.size() - off) {
            error = "tensor " + tensors_[t].name + " runs past the end of the file (is the download finished?)";
            return false;
        }
        tensors_[t].data = file_.data() + off;
        by_name_[tensors_[t].name] = t;
    }
    return true;
}

const Meta* Gguf::meta(const std::string& key) const {
    auto it = meta_.find(key);
    return it == meta_.end() ? nullptr : &it->second;
}

int64_t Gguf::get_int(const std::string& key, int64_t fallback) const {
    const Meta* m = meta(key);
    if (!m) return fallback;
    if (m->kind == Meta::Int || m->kind == Meta::Float) return m->i;
    if (m->kind == Meta::Bool) return m->b ? 1 : 0;
    return fallback;
}

double Gguf::get_float(const std::string& key, double fallback) const {
    const Meta* m = meta(key);
    if (!m || (m->kind != Meta::Int && m->kind != Meta::Float)) return fallback;
    return m->f;
}

std::string Gguf::get_str(const std::string& key, const std::string& fallback) const {
    const Meta* m = meta(key);
    return m && m->kind == Meta::Str ? m->s : fallback;
}

const Tensor* Gguf::tensor(const std::string& name) const {
    auto it = by_name_.find(name);
    return it == by_name_.end() ? nullptr : &tensors_[it->second];
}

}  // namespace tide
