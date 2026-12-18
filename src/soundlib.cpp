#include "soundlib.h"

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <set>

#include "util.h"

namespace aether {
namespace fs = std::filesystem;

namespace {

uint64_t fnv(const std::string& s, uint64_t h) {
    for (unsigned char c : s) {
        h ^= c;
        h *= 1099511628211ULL;
    }
    return h;
}

std::string hex64(uint64_t v) {
    char buf[17];
    std::snprintf(buf, sizeof buf, "%016llx", static_cast<unsigned long long>(v));
    return buf;
}

std::string lower(std::string s) {
    for (char& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

std::vector<std::string> split_words(const std::string& text) {
    std::vector<std::string> out;
    std::string cur;
    for (unsigned char c : text) {
        if (c >= 0x80 || std::isalnum(c)) cur += static_cast<char>(std::tolower(c));
        else if (!cur.empty()) { out.push_back(cur); cur.clear(); }
    }
    if (!cur.empty()) out.push_back(cur);
    return out;
}

std::string clip(const std::string& s, size_t points) { return utf8_prefix(trim(s), points); }

uint32_t le32(const std::string& s, size_t at) {
    return static_cast<unsigned char>(s[at]) | (static_cast<unsigned char>(s[at + 1]) << 8) |
           (static_cast<unsigned char>(s[at + 2]) << 16) | (static_cast<uint32_t>(static_cast<unsigned char>(s[at + 3])) << 24);
}

std::vector<std::string> clean_tags(const std::vector<std::string>& in) {
    std::vector<std::string> out;
    for (const std::string& t : in) {
        std::string w = lower(clip(t, 32));
        std::string flat;
        for (char c : w) flat += (c == '\n' || c == '\r' || c == ',') ? ' ' : c;
        flat = collapse_spaces(flat);
        if (flat.empty()) continue;
        if (std::find(out.begin(), out.end(), flat) == out.end()) out.push_back(flat);
        if (out.size() >= 16) break;
    }
    return out;
}

}  // namespace

std::string sound_words(const std::string& text) {
    std::string out;
    for (const std::string& w : split_words(text)) out += (out.empty() ? "" : " ") + w;
    return out;
}

bool SoundLibrary::audio_ext(const std::string& ext) {
    static const char* ok[] = {"wav", "mp3", "ogg", "flac", "m4a", "aac", "opus"};
    for (const char* e : ok) if (ext == e) return true;
    return false;
}

double SoundLibrary::wav_seconds(const std::string& b) {
    if (b.size() < 44 || b.compare(0, 4, "RIFF") != 0 || b.compare(8, 4, "WAVE") != 0) return 0;
    uint32_t rate = 0, channels = 0, bits = 0;
    size_t i = 12;
    while (i + 8 <= b.size()) {
        const uint32_t len = le32(b, i + 4);
        if (b.compare(i, 4, "fmt ") == 0 && i + 8 + 16 <= b.size()) {
            channels = static_cast<unsigned char>(b[i + 10]) | (static_cast<unsigned char>(b[i + 11]) << 8);
            rate = le32(b, i + 12);
            bits = static_cast<unsigned char>(b[i + 22]) | (static_cast<unsigned char>(b[i + 23]) << 8);
        } else if (b.compare(i, 4, "data") == 0) {
            const uint64_t avail = b.size() - (i + 8);
            const uint64_t n = std::min<uint64_t>(len, avail);
            if (!rate || !channels || !bits) return 0;
            return static_cast<double>(n) / (static_cast<double>(rate) * channels * (bits / 8.0));
        }
        const uint64_t next = static_cast<uint64_t>(i) + 8 + len + (len & 1);
        if (next <= i || next > b.size()) break;
        i = static_cast<size_t>(next);
    }
    return 0;
}

std::string SoundLibrary::content_id(const std::string& bytes) {
    return hex64(fnv(bytes, 14695981039346656037ULL)) + hex64(fnv(bytes, 0x9E3779B97F4A7C15ULL ^ bytes.size()));
}

SoundLibrary::SoundLibrary(fs::path dir) : dir_(std::move(dir)) {}

void SoundLibrary::load_locked() const {
    if (loaded_) return;
    loaded_ = true;
    items_.clear();
    std::string text;
    Json root;
    if (!read_file(dir_ / "library.json", text) || !Json::parse(text, root) || !root.at("sounds").is_array()) return;
    std::set<std::string> seen;
    for (const Json& j : root.at("sounds").items()) {
        SoundInfo s;
        s.id = j.get_str("id");
        s.ext = j.get_str("ext");
        if (!is_hex_id(s.id) || !audio_ext(s.ext) || !seen.insert(s.id).second) continue;
        std::error_code ec;
        if (!fs::is_regular_file(dir_ / (s.id + "." + s.ext), ec)) continue;  // the file went away
        s.name = j.get_str("name");
        for (const Json& t : j.at("tags").items()) if (t.is_string()) s.tags.push_back(t.str());
        s.description = j.get_str("description");
        s.source = j.get_str("source");
        s.bytes = j.at("bytes").integer();
        s.seconds = j.at("seconds").number();
        s.created = j.get_str("created");
        s.uses = j.at("uses").integer();
        items_.push_back(std::move(s));
    }
}

Json SoundLibrary::to_json(const SoundInfo& s) const {
    Json j = Json::object();
    j.set("id", s.id);
    j.set("name", s.name);
    Json tags = Json::array();
    for (const auto& t : s.tags) tags.push(t);
    j.set("tags", tags);
    j.set("description", s.description);
    j.set("source", s.source);
    j.set("ext", s.ext);
    j.set("bytes", s.bytes);
    // Tenths of a second keep the file simple and exact.
    j.set("seconds", Json(static_cast<double>(static_cast<long long>(s.seconds * 100 + 0.5)) / 100.0));
    j.set("created", s.created);
    j.set("uses", s.uses);
    return j;
}

void SoundLibrary::save_locked() const {
    Json root = Json::object();
    Json arr = Json::array();
    for (const SoundInfo& s : items_) arr.push(to_json(s));
    root.set("sounds", arr);
    std::error_code ec;
    fs::create_directories(dir_, ec);
    write_file_atomic(dir_ / "library.json", root.dump());
}

std::optional<SoundInfo> SoundLibrary::add(const std::string& bytes, const std::string& raw_ext, const std::string& name,
                                           const std::vector<std::string>& tags, const std::string& description,
                                           const std::string& source, std::string& error, bool* added) {
    if (added) *added = false;
    const std::string ext = lower(raw_ext);
    if (!audio_ext(ext)) { error = "that is not a sound file (wav, mp3, ogg, flac, m4a, aac or opus)"; return std::nullopt; }
    if (bytes.size() < 64) { error = "that sound file is empty"; return std::nullopt; }
    if (bytes.size() > kMaxBytes) { error = "sounds must be 25 MB or smaller"; return std::nullopt; }
    const std::string id = content_id(bytes);
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
    std::vector<std::string> new_tags = clean_tags(tags);
    for (SoundInfo& s : items_) {
        if (s.id != id) continue;
        bool changed = false;
        for (const auto& t : new_tags)
            if (s.tags.size() < 16 && std::find(s.tags.begin(), s.tags.end(), t) == s.tags.end()) { s.tags.push_back(t); changed = true; }
        if (s.description.empty() && !trim(description).empty()) { s.description = clip(description, 400); changed = true; }
        if (changed) { try { save_locked(); } catch (const std::exception&) {} }
        return s;
    }
    SoundInfo s;
    s.id = id;
    s.ext = ext;
    s.name = clip(name, 80);
    if (s.name.empty()) s.name = "Sound " + id.substr(0, 6);
    s.tags = new_tags;
    s.description = clip(description, 400);
    s.source = clip(source, 40);
    s.bytes = static_cast<long long>(bytes.size());
    s.seconds = ext == "wav" ? wav_seconds(bytes) : 0;
    s.created = now_iso();
    try {
        std::error_code ec;
        fs::create_directories(dir_, ec);
        write_file_atomic(dir_ / (id + "." + ext), bytes);
        items_.push_back(s);
        save_locked();
    } catch (const std::exception&) {
        if (!items_.empty() && items_.back().id == id) items_.pop_back();
        error = "it could not be saved to the library";
        return std::nullopt;
    }
    if (added) *added = true;
    return s;
}

std::vector<SoundInfo> SoundLibrary::search(const std::string& query, const std::string& source, size_t limit) const {
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
    const std::vector<std::string> words = split_words(query);
    const std::string want_source = lower(source);
    struct Hit { int score; size_t order; const SoundInfo* s; };
    std::vector<Hit> hits;
    for (size_t i = 0; i < items_.size(); ++i) {
        const SoundInfo& s = items_[i];
        if (!want_source.empty() && lower(s.source) != want_source) continue;
        std::string tags;
        for (const auto& t : s.tags) tags += t + " ";
        const std::string n = sound_words(s.name), t = sound_words(tags), d = sound_words(s.description), so = sound_words(s.source);
        int score = 0;
        bool all = true;
        for (const std::string& w : words) {
            int got = 0;
            if (n.find(w) != std::string::npos) got += 6;
            if (t.find(w) != std::string::npos) got += 4;
            if (so.find(w) != std::string::npos) got += 3;
            if (d.find(w) != std::string::npos) got += 2;
            if (!got) { all = false; break; }
            score += got;
        }
        if (!all) continue;
        if (!words.empty() && n == sound_words(query)) score += 10;  // the exact name
        hits.push_back({score, i, &s});
    }
    std::stable_sort(hits.begin(), hits.end(), [](const Hit& a, const Hit& b) {
        if (a.score != b.score) return a.score > b.score;
        return a.order > b.order;  // newer first
    });
    std::vector<SoundInfo> out;
    for (const Hit& h : hits) {
        if (out.size() >= limit) break;
        out.push_back(*h.s);
    }
    return out;
}

std::optional<SoundInfo> SoundLibrary::info(const std::string& id) const {
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
    for (const SoundInfo& s : items_) if (s.id == id) return s;
    return std::nullopt;
}

std::optional<fs::path> SoundLibrary::file(const std::string& id) const {
    if (!is_hex_id(id)) return std::nullopt;
    auto s = info(id);
    if (!s) return std::nullopt;
    return dir_ / (s->id + "." + s->ext);
}

std::optional<std::string> SoundLibrary::read(const std::string& id, SoundInfo* out) {
    if (!is_hex_id(id)) return std::nullopt;
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
    for (SoundInfo& s : items_) {
        if (s.id != id) continue;
        std::string bytes;
        if (!read_file(dir_ / (s.id + "." + s.ext), bytes)) return std::nullopt;
        s.uses++;
        try { save_locked(); } catch (const std::exception&) {}
        if (out) *out = s;
        return bytes;
    }
    return std::nullopt;
}

bool SoundLibrary::remove(const std::string& id) {
    if (!is_hex_id(id)) return false;
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
    for (size_t i = 0; i < items_.size(); ++i) {
        if (items_[i].id != id) continue;
        std::error_code ec;
        fs::remove(dir_ / (id + "." + items_[i].ext), ec);
        items_.erase(items_.begin() + static_cast<long>(i));
        try { save_locked(); } catch (const std::exception&) {}
        return true;
    }
    return false;
}

size_t SoundLibrary::count() const {
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
    return items_.size();
}

std::map<std::string, size_t> SoundLibrary::sources() const {
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
    std::map<std::string, size_t> out;
    for (const SoundInfo& s : items_) out[s.source]++;
    return out;
}

size_t SoundLibrary::import_folder(const fs::path& folder, const std::string& source, const std::atomic<bool>* cancel) {
    std::error_code ec;
    if (!fs::is_directory(folder, ec)) return 0;
    size_t added_count = 0;
    fs::recursive_directory_iterator it(folder, fs::directory_options::skip_permission_denied, ec), end;
    for (; !ec && it != end; it.increment(ec)) {
        if (cancel && cancel->load()) break;
        std::error_code e2;
        if (!it->is_regular_file(e2)) continue;
        std::string ext = lower(it->path().extension().string());
        if (!ext.empty()) ext.erase(0, 1);
        if (!audio_ext(ext)) continue;
        const auto size = it->file_size(e2);
        if (e2 || size < 64 || size > kMaxBytes) continue;
        std::string bytes;
        if (!read_file(it->path(), bytes)) continue;
        std::string stem = it->path().stem().string();
        std::vector<std::string> tags = split_words(stem);
        // The folders it sits in (below the one given) are tags too: farside/audio/ui/click.wav -> ui.
        fs::path rel = it->path().parent_path().lexically_relative(folder);
        for (const auto& part : rel) {
            const std::string p = part.string();
            if (p.empty() || p == "." || p == "..") continue;
            for (const auto& w : split_words(p)) tags.push_back(w);
        }
        std::string name = stem;
        for (char& c : name) if (c == '_' || c == '-') c = ' ';
        std::string error;
        bool added = false;
        if (add(bytes, ext, name, tags, "", source, error, &added) && added) added_count++;
    }
    return added_count;
}

// Pack layout: "AETHSND1\n", 8 hex digits (length of the list), "\n", the list as JSON
// [{name,tags,description,source,ext,size}], then the files one after another.
long long SoundLibrary::import_pack(const std::string& pack) {
    static const char magic[] = "AETHSND1\n";
    const size_t m = sizeof(magic) - 1;
    if (pack.size() < m + 9 || pack.compare(0, m, magic) != 0) return -1;
    size_t listlen = 0;
    for (size_t i = 0; i < 8; ++i) {
        const char c = pack[m + i];
        int v = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
        if (v < 0) return -1;
        listlen = listlen * 16 + static_cast<size_t>(v);
    }
    if (pack[m + 8] != '\n') return -1;
    const size_t list_at = m + 9;
    if (listlen > pack.size() || list_at + listlen > pack.size()) return -1;
    Json list;
    if (!Json::parse(std::string_view(pack).substr(list_at, listlen), list) || !list.is_array()) return -1;
    size_t at = list_at + listlen;
    long long added_count = 0;
    for (const Json& e : list.items()) {
        const long long size = e.at("size").integer(-1);
        if (size < 0 || static_cast<unsigned long long>(size) > pack.size() - at) return -1;
        std::vector<std::string> tags;
        for (const Json& t : e.at("tags").items()) if (t.is_string()) tags.push_back(t.str());
        std::string error;
        bool added = false;
        add(pack.substr(at, static_cast<size_t>(size)), e.get_str("ext"), e.get_str("name"), tags,
            e.get_str("description"), e.get_str("source"), error, &added);
        if (added) added_count++;
        at += static_cast<size_t>(size);
    }
    return added_count;
}

}  // namespace aether
