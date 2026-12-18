// Aether's sound library: every sound Aether makes or is given is kept here with a name, tags and a
// description, so it can find and reuse it later. Files live in <dir>/<id>.<ext>, the list in <dir>/library.json.
#pragma once

#include <atomic>
#include <filesystem>
#include <functional>
#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "json.h"

namespace aether {

struct SoundInfo {
    std::string id;           // 32 lowercase hex digits, from the content, so the same sound is stored once
    std::string name;
    std::vector<std::string> tags;
    std::string description;
    std::string source;       // "Brawl Bots", "Farside", "Aether", "Made by Aether", "Added by you"
    std::string ext;          // wav, mp3, ogg, flac, m4a, aac, opus
    long long bytes = 0;
    double seconds = 0;       // 0 when unknown (only WAV files are measured)
    std::string created;
    long long uses = 0;
};

class SoundLibrary {
public:
    explicit SoundLibrary(std::filesystem::path dir);

    // Stores a sound. The same bytes are never stored twice: the first entry stays and gets any new tags.
    // Returns the entry, or nothing with error set (not audio, too big, disk problem).
    std::optional<SoundInfo> add(const std::string& bytes, const std::string& ext, const std::string& name,
                                 const std::vector<std::string>& tags, const std::string& description,
                                 const std::string& source, std::string& error, bool* added = nullptr);

    // Best matches first. Every word of the query must appear in the name, tags, description or source.
    // An empty query lists everything, newest first. source: only that source when not empty.
    std::vector<SoundInfo> search(const std::string& query, const std::string& source = {}, size_t limit = 20) const;
    std::optional<SoundInfo> info(const std::string& id) const;
    // The file's bytes; counts as one use.
    std::optional<std::string> read(const std::string& id, SoundInfo* out = nullptr);
    std::optional<std::filesystem::path> file(const std::string& id) const;
    bool remove(const std::string& id);
    size_t count() const;
    std::map<std::string, size_t> sources() const;  // source -> number of sounds

    // Copies every sound file under a folder into the library (never moves or changes the originals).
    // Returns how many were new. cancel is polled between files.
    size_t import_folder(const std::filesystem::path& folder, const std::string& source,
                         const std::atomic<bool>* cancel = nullptr);
    // A bundled pack (see tools/build_sound_pack.py). Returns how many were new; -1 if the pack is damaged.
    long long import_pack(const std::string& pack);

    // The files a person may add: extension check in lower case, no dot.
    static bool audio_ext(const std::string& ext);
    // Seconds of a WAV file, or 0.
    static double wav_seconds(const std::string& bytes);
    static std::string content_id(const std::string& bytes);
    static constexpr size_t kMaxBytes = 25u * 1024 * 1024;

    Json to_json(const SoundInfo& s) const;

private:
    void load_locked() const;
    void save_locked() const;

    std::filesystem::path dir_;
    mutable std::mutex lock_;
    mutable bool loaded_ = false;
    mutable std::vector<SoundInfo> items_;
};

// "Hit Heavy!" -> "hit heavy"; used for matching.
std::string sound_words(const std::string& text);

}  // namespace aether
