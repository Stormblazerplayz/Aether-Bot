// Local AI: models that run on this PC through Ollama (https://ollama.com), spoken to over
// http://127.0.0.1:11434. Nothing here ever leaves the PC, and no API key is needed.
//
// The rules about what fits are plain functions, so they can be tested without Ollama:
// a model "fits well" if it needs at most 55% of the PC's memory, "fits, close other apps"
// up to 65%, and is "too big" beyond that. On a 16 GB PC that is about 8.7 GB and 10.3 GB, so
// the 4B and 8B models are comfortable and a 14B one is not offered.
#pragma once

#include <atomic>
#include <functional>
#include <iterator>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "json.h"
#include "upstream.h"

namespace aether {

// ---- what fits
enum class Fit { Great, Ok, No };

inline constexpr double kFitGreat = 0.55;
inline constexpr double kFitOk = 0.65;

Fit fit_for(double need_gb, double total_gb);
const char* fit_name(Fit fit);                 // "great", "ok" or "no"
double budget_gb(double total_gb);             // the most a model may use and still fit well
double estimate_need_gb(long long file_bytes);  // for a model that is not in the list below

// The models offered, smallest first. need_gb is the memory the model uses while chatting:
// its file, plus room to remember 8192 tokens, plus a little for the program itself.
struct CatalogModel {
    const char* id;  // the Ollama name
    const char* label;
    const char* note;
    double download_gb;
    double need_gb;
};

inline constexpr CatalogModel kLocalCatalog[] = {
    {"llama3.2:1b", "Llama 3.2 1B", "Tiny and very quick. Good for simple questions.", 1.3, 1.9},
    {"llama3.2:3b", "Llama 3.2 3B", "A quick everyday helper.", 2.0, 3.2},
    {"qwen3:4b", "Qwen3 4B", "Clever for its size. A great first pick.", 2.5, 4.0},
    {"phi4-mini", "Phi-4 mini", "Good at maths and puzzles.", 2.5, 4.1},
    {"gemma3:4b", "Gemma 3 4B", "A friendly writer.", 3.3, 4.7},
    {"qwen2.5-coder:7b", "Qwen2.5 Coder 7B", "Made for writing code.", 4.7, 5.5},
    {"qwen3:8b", "Qwen3 8B", "The smartest of the everyday models.", 5.2, 6.7},
    {"gemma3:12b", "Gemma 3 12B", "Big and clever. Close other apps while it runs.", 8.1, 10.0},
    {"qwen3:14b", "Qwen3 14B", "Very capable. Needs a lot of memory.", 9.3, 10.9},
    {"gpt-oss:20b", "gpt-oss 20B", "OpenAI's open model. Needs a lot of memory.", 14.0, 15.5},
    {"qwen3:30b", "Qwen3 30B", "Huge, but only part of it wakes at a time, so it is quick.", 19.0, 20.1},
};
inline constexpr size_t kLocalCatalogSize = std::size(kLocalCatalog);

// Lower case, with ":latest" added when no version is named, so "phi4-mini" matches "phi4-mini:latest".
std::string canonical_tag(std::string_view tag);
const CatalogModel* find_catalog_model(std::string_view tag);
// The model to suggest first on a PC with this much memory ("" if nothing fits well).
std::string recommended_tag(double total_gb);

// What Ollama said, in words the page knows (kinds local_missing, local_memory and local).
UpstreamError local_error(int http_status, std::string_view message);
// Ollama's download step names, in plain words.
std::string pull_message(std::string_view status);

// ---- the plain-HTTP pieces, public so they can be tested
// Decodes a "Transfer-Encoding: chunked" body that arrives in any pieces.
class ChunkedDecoder {
public:
    // False if the data is not valid chunked data.
    bool feed(std::string_view in, const std::function<void(std::string_view)>& emit);
    bool finished() const { return state_ == State::Done; }

private:
    enum class State { Size, Data, DataEnd, Trailer, Done };
    State state_ = State::Size;
    std::string line_;
    size_t remaining_ = 0;
};

// Splits a stream into lines (Ollama sends one JSON object per line).
class LineSplitter {
public:
    void feed(std::string_view in, const std::function<void(const std::string&)>& on_line);
    void flush(const std::function<void(const std::string&)>& on_line);  // the last line, if it had no newline

private:
    std::string line_;
};

// ---- the engine
struct LocalConfig {
    ApiEndpoint endpoint{"127.0.0.1", 11434, false};
    double fake_ram_gb = 0;  // tests only: pretend the PC has this much memory (half of it free)
};

struct RamInfo {
    double total_gb = 0;
    double free_gb = 0;
};

struct LocalFailure {
    int status;
    std::string message;
    std::string code;
};

struct InstalledModel {
    std::string name;
    long long size = 0;
    bool cloud = false;  // one of Ollama's cloud models: it runs on Ollama's servers, not on this PC
};

class LocalAi {
public:
    explicit LocalAi(LocalConfig config = {});

    // Everything the Local AI page shows: the engine, the memory, the models, the download.
    Json status();

    RamInfo ram() const;
    bool engine_running() const;
    // Is there an ollama.exe on this PC at all? (Running or not.)
    bool engine_installed() const;
    // The models Ollama has (nothing if it is not answering).
    std::optional<std::vector<InstalledModel>> installed() const;

    // Each returns nothing on success.
    std::optional<LocalFailure> begin_pull(const std::string& tag);
    void cancel_pull();
    std::optional<LocalFailure> remove_model(const std::string& tag);
    std::optional<LocalFailure> start_engine();
    std::optional<LocalFailure> unload_all();

    // Streams a reply. request is shaped like a Messages API request (model without "local:",
    // system, messages of text blocks). Text between <think> tags is dropped.
    std::optional<UpstreamError> chat(const Json& request, const std::function<bool(const std::string&)>& on_text,
                                      const std::function<bool()>& cancelled, Usage& usage) const;

    void stop();  // the app is closing: end a download in progress

private:
    struct PullJob;
    std::string call(const char* method, const std::string& path, const std::string& body, int& code,
                     int idle_ms = 5000) const;
    std::vector<InstalledModel> models_at(const std::string& path) const;

    LocalConfig config_;
    mutable std::mutex lock_;
    std::shared_ptr<PullJob> pull_;
};

}  // namespace aether
