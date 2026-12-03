// SHA-256 (FIPS 180-4), written out so the update check gives the same answer on every PC.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace aether {

class Sha256 {
public:
    Sha256();
    void update(const void* data, size_t size);
    void update(std::string_view data) { update(data.data(), data.size()); }
    // Finishes the hash and returns 64 lowercase hex digits. Call it once.
    std::string hex();

private:
    void feed(const uint8_t* data, size_t size);
    void block(const uint8_t* chunk);

    uint32_t h_[8];
    uint8_t buffer_[64];
    size_t buffered_ = 0;
    uint64_t total_ = 0;  // bytes given to update()
};

std::string sha256_hex(std::string_view data);

}  // namespace aether
