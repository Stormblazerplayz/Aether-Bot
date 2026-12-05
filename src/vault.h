// The Anthropic API key, stored encrypted with Windows DPAPI.
//
// DPAPI ties the file to this Windows user account: copying the file elsewhere or
// reading it as another user does not work. The key is never written in plain text.
#pragma once

#include <filesystem>
#include <optional>
#include <string>
#include <utility>

namespace aether {

class KeyVault {
public:
    explicit KeyVault(std::filesystem::path path) : path_(std::move(path)) {}

    bool has_key() const;
    void save(const std::string& key) const;        // throws std::runtime_error
    std::optional<std::string> load() const;        // nothing if no file; throws if it cannot be read
    void clear() const;

private:
    std::filesystem::path path_;
};

}  // namespace aether
