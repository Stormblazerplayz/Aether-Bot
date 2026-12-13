// Reads only the header of a GGUF file, to learn which tensor number formats it uses. The picker
// uses this to mark a model Aether's engine (Tide) cannot read yet, before the model is chosen.
// No weights are read: the header's key/value table is skipped and the tensor list is kept.
#pragma once

#include <cstdint>
#include <filesystem>
#include <istream>
#include <optional>
#include <string>
#include <vector>

namespace aether {

// The number formats Tide reads (the same list as engine/src/gguf.cpp's type table).
bool tide_reads_tensor_type(uint32_t type);

struct GgufHeader {
    bool ok = false;
    std::string error;            // why it could not be read, when ok is false
    std::vector<uint32_t> types;  // one per tensor, in file order
};

// Parses the header from a stream positioned at the start of the file. Never reads past the header.
GgufHeader read_gguf_header(std::istream& in);

// kHeaderDamaged is returned for a file whose header cannot be read at all.
constexpr uint32_t kHeaderDamaged = 0xFFFFFFFFu;

// The first tensor format Tide cannot read (or kHeaderDamaged), if the file has a problem. Results are
// cached per path, size and time of change, so the picker does not reread a header on every page load.
std::optional<uint32_t> unreadable_tensor_type(const std::filesystem::path& file);

}  // namespace aether
