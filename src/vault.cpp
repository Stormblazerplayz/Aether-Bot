#include "vault.h"

#include <windows.h>
#include <dpapi.h>

#include <stdexcept>

#include "util.h"

namespace aether {

namespace {

constexpr char kEntropy[] = "aether-api-key-v1";

DATA_BLOB blob(std::string_view data) {
    DATA_BLOB b;
    b.cbData = static_cast<DWORD>(data.size());
    b.pbData = reinterpret_cast<BYTE*>(const_cast<char*>(data.data()));
    return b;
}

std::string take(DATA_BLOB& out) {
    std::string result(reinterpret_cast<char*>(out.pbData), out.cbData);
    SecureZeroMemory(out.pbData, out.cbData);
    LocalFree(out.pbData);
    return result;
}

}  // namespace

bool KeyVault::has_key() const {
    std::error_code ec;
    return std::filesystem::is_regular_file(path_, ec);
}

void KeyVault::save(const std::string& key) const {
    DATA_BLOB in = blob(key);
    DATA_BLOB entropy = blob(std::string_view(kEntropy, sizeof kEntropy - 1));
    DATA_BLOB out{};
    if (!CryptProtectData(&in, L"Aether API key", &entropy, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &out)) {
        throw std::runtime_error("Windows could not encrypt the key");
    }
    write_file_atomic(path_, take(out));
}

std::optional<std::string> KeyVault::load() const {
    if (!has_key()) return std::nullopt;
    std::string stored;
    if (!read_file(path_, stored)) throw std::runtime_error("cannot read the saved key");
    DATA_BLOB in = blob(stored);
    DATA_BLOB entropy = blob(std::string_view(kEntropy, sizeof kEntropy - 1));
    DATA_BLOB out{};
    if (!CryptUnprotectData(&in, nullptr, &entropy, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &out)) {
        throw std::runtime_error("Windows could not decrypt the saved key");
    }
    return take(out);
}

void KeyVault::clear() const {
    std::error_code ec;
    std::filesystem::remove(path_, ec);
    if (ec) throw std::runtime_error("cannot delete the saved key");
}

}  // namespace aether
