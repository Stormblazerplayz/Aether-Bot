// Tide: reading a GGUF model file.
//
// The file is mapped, never copied. The weights of a 35B model are bigger than the RAM of most
// PCs, so they stay in the file and the operating system pages in the parts a token needs.
// Only the parts of the format Tide uses are understood; anything else is a clear error.
#pragma once

#include <cstddef>
#include <cstdint>
#include <map>
#include <string>
#include <vector>

namespace tide {

enum class GType : uint32_t {
    F32 = 0, F16 = 1, Q4_0 = 2, Q4_1 = 3, Q5_0 = 6, Q5_1 = 7, Q8_0 = 8,
    Q2_K = 10, Q3_K = 11, Q4_K = 12, Q5_K = 13, Q6_K = 14, Q8_K = 15, BF16 = 30,
};

const char* type_name(GType t);
bool type_known(uint32_t t);
size_t type_block(GType t);       // elements per block
size_t type_block_bytes(GType t);  // bytes per block
size_t row_bytes(GType t, int64_t n);

struct Tensor {
    std::string name;
    GType type = GType::F32;
    int64_t ne[4] = {1, 1, 1, 1};  // ne[0] is the row length (GGUF order)
    int n_dims = 0;
    const uint8_t* data = nullptr;
    size_t bytes = 0;
    int64_t rows() const { return ne[1] * ne[2] * ne[3]; }
};

// A metadata value. Arrays keep their items; strings and numbers are flattened.
struct Meta {
    enum Kind { Int, Float, Bool, Str, Arr } kind = Int;
    int64_t i = 0;
    double f = 0;
    bool b = false;
    std::string s;
    std::vector<Meta> arr;
};

class MappedFile {
public:
    MappedFile() = default;
    ~MappedFile();
    MappedFile(const MappedFile&) = delete;
    MappedFile& operator=(const MappedFile&) = delete;
    bool open(const std::string& path, std::string& error);
    const uint8_t* data() const { return data_; }
    size_t size() const { return size_; }

private:
    uint8_t* data_ = nullptr;
    size_t size_ = 0;
#ifdef _WIN32
    void* file_ = nullptr;
    void* mapping_ = nullptr;
#else
    int fd_ = -1;
#endif
};

class Gguf {
public:
    bool open(const std::string& path, std::string& error);

    const Meta* meta(const std::string& key) const;
    int64_t get_int(const std::string& key, int64_t fallback) const;
    double get_float(const std::string& key, double fallback) const;
    std::string get_str(const std::string& key, const std::string& fallback = {}) const;
    bool has(const std::string& key) const { return meta_.count(key) != 0; }

    const Tensor* tensor(const std::string& name) const;
    const std::vector<Tensor>& tensors() const { return tensors_; }
    const MappedFile& file() const { return file_; }
    uint64_t version() const { return version_; }

private:
    MappedFile file_;
    uint64_t version_ = 0;
    std::map<std::string, Meta> meta_;
    std::vector<Tensor> tensors_;
    std::map<std::string, size_t> by_name_;
};

}  // namespace tide
