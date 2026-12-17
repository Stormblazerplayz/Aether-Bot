#include "local_models.h"

#include "gguf_types.h"

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <set>

#include "config.h"
#include "local_engine.h"

namespace aether {

namespace {

// "qwen3-8b.gguf" -> "qwen3-8b" for the label. The size goes in the note, in GB.
std::string gb_text(std::uintmax_t bytes) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.1f GB", static_cast<double>(bytes) / (1024.0 * 1024.0 * 1024.0));
    return buf;
}

}  // namespace

std::vector<LocalModel> scan_gguf_models(const std::filesystem::path& dir, const std::string& id_prefix) {
    std::vector<LocalModel> out;
    std::error_code ec;
    if (!std::filesystem::is_directory(dir, ec)) return out;
    std::vector<std::pair<std::string, std::uintmax_t>> files;
    for (const auto& entry : std::filesystem::directory_iterator(dir, ec)) {
        if (ec) break;
        std::error_code file_ec;
        if (!entry.is_regular_file(file_ec)) continue;
        std::string name = entry.path().filename().u8string();
        std::string ext = entry.path().extension().u8string();
        std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        if (ext != ".gguf") continue;
        // A vision projector (mmproj-*) is a helper file for a vision model, not a model to chat with.
        if (name.rfind("mmproj", 0) == 0) continue;
        uintmax_t size = entry.file_size(file_ec);
        files.emplace_back(name, file_ec ? 0 : size);
    }
    std::sort(files.begin(), files.end());
    for (const auto& [name, size] : files) {
        LocalModel m;
        m.id = "local:gguf:" + (id_prefix.empty() ? name : id_prefix + "/" + name);
        if (!config::is_local_model_id(m.id)) continue;
        m.file = name;
        m.folder = dir.u8string();
        m.label = name.substr(0, name.size() - 5);  // drop ".gguf"
        m.note = (id_prefix.empty() ? std::string() : id_prefix + ", ") + "on this PC, " + gb_text(size);
        // A file Tide cannot read is listed, greyed out, so the person can see why it is not chosen.
        if (auto bad = unreadable_tensor_type(dir / std::filesystem::u8path(name))) {
            m.readable = false;
            m.unreadable_type = *bad;
            if (*bad == kUnsupportedArch) {
                std::string arch = gguf_architecture(dir / std::filesystem::u8path(name));
                m.note += arch.empty() ? " · model type not supported yet" : " · " + arch + " models not supported yet";
            } else {
                m.note += " · not supported yet";
            }
        }
        out.push_back(std::move(m));
    }
    return out;
}

std::vector<std::filesystem::path> model_folders(const std::filesystem::path& models_dir,
                                                 const std::filesystem::path& list_file,
                                                 const std::filesystem::path& home) {
    std::vector<std::filesystem::path> candidates{models_dir};
    std::ifstream in(list_file);
    for (std::string line; std::getline(in, line);) {
        while (!line.empty() && (line.back() == '\r' || line.back() == ' ' || line.back() == '\t')) line.pop_back();
        size_t first = line.find_first_not_of(" \t");
        if (first == std::string::npos || line[first] == '#') continue;
        candidates.push_back(std::filesystem::u8path(line.substr(first)));
    }
    if (!home.empty()) {
        candidates.push_back(home / "Documents" / "Projects" / "Nimbus" / "data" / "llm" / "gguf");
        candidates.push_back(home / "Documents" / "Projects" / "NotchAssistant" / "data" / "llm" / "gguf");
        // Hugging Face cache, where Unsloth's downloads go: hub/models--<org>--<repo>/snapshots/<hash>/.
        std::error_code ec;
        const std::filesystem::path hub = home / ".cache" / "huggingface" / "hub";
        for (const auto& repo : std::filesystem::directory_iterator(hub, ec)) {
            if (ec) break;
            if (repo.path().filename().u8string().rfind("models--", 0) != 0) continue;
            for (const auto& snap : std::filesystem::directory_iterator(repo.path() / "snapshots", ec)) {
                if (!ec) candidates.push_back(snap.path());
            }
            ec.clear();
        }
    }
    std::vector<std::filesystem::path> out;
    for (const auto& dir : candidates) {
        std::error_code ec;
        if (!std::filesystem::is_directory(dir, ec)) continue;
        bool seen = false;
        for (const auto& kept : out) {
            if (std::filesystem::equivalent(kept, dir, ec)) seen = true;
        }
        if (!seen) out.push_back(dir);
    }
    return out;
}

std::vector<LocalModel> scan_model_folders(const std::vector<std::filesystem::path>& folders) {
    std::vector<LocalModel> out;
    std::set<std::string> ids;
    for (const auto& dir : folders) {
        // A Hugging Face snapshot folder is named by its hash; its repo folder, models--org--name,
        // gives the prefix, so two repos with the same file name both show.
        std::string prefix;
        if (dir.parent_path().filename().u8string() == "snapshots") {
            std::string repo = dir.parent_path().parent_path().filename().u8string();
            if (repo.rfind("models--", 0) == 0) {
                prefix = repo.substr(8);
                for (size_t at = prefix.find("--"); at != std::string::npos; at = prefix.find("--")) {
                    prefix.replace(at, 2, "/");
                }
            }
        }
        for (LocalModel& m : scan_gguf_models(dir, prefix)) {
            if (!ids.insert(m.id).second) continue;
            out.push_back(std::move(m));
        }
    }
    return out;
}

std::vector<LocalModel> ollama_entries(const std::vector<std::string>& names) {
    std::vector<LocalModel> out;
    for (const std::string& name : names) {
        LocalModel m;
        m.id = "local:ollama:" + name;
        if (!config::is_local_model_id(m.id)) continue;
        m.ollama_name = name;
        m.label = name;
        m.note = "Ollama, on this PC";
        out.push_back(std::move(m));
    }
    return out;
}

std::vector<std::string> parse_ollama_tags(const std::string& text) {
    std::vector<std::string> names;
    Json j;
    if (!Json::parse(text, j)) return names;
    const Json& list = j.at("models");
    if (!list.is_array()) return names;
    for (const Json& item : list.items()) {
        std::string name = item.get_str("name");
        if (!name.empty()) names.push_back(name);
    }
    return names;
}

Json ollama_chat_body(const Json& request, const std::string& ollama_name) {
    std::string system;
    std::vector<PlainMessage> plain = plain_messages(request, &system);
    Json messages = Json::array();
    if (!system.empty()) {
        Json m = Json::object();
        m.set("role", "system");
        m.set("content", system);
        messages.push(std::move(m));
    }
    for (const PlainMessage& p : plain) {
        Json m = Json::object();
        m.set("role", p.role);
        m.set("content", p.content);
        messages.push(std::move(m));
    }
    Json options = Json::object();
    long long asked = request.at("max_tokens").integer(LocalEngine::kMaxNewTokens);
    if (asked < 1 || asked > LocalEngine::kMaxNewTokens) asked = LocalEngine::kMaxNewTokens;
    options.set("num_predict", asked);
    options.set("num_ctx", static_cast<long long>(LocalEngine::kContextTokens));
    Json body = Json::object();
    body.set("model", ollama_name);
    body.set("messages", std::move(messages));
    body.set("stream", true);
    body.set("options", std::move(options));
    return body;
}

bool parse_ollama_line(const std::string& line, OllamaPiece& out) {
    Json j;
    if (!Json::parse(line, j) || !j.is_object()) return false;
    const Json& error = j.at("error");
    if (error.is_string()) out.error = error.str();
    out.text = j.at("message").get_str("content");
    const Json& calls = j.at("message").at("tool_calls");
    if (calls.is_array()) out.tool_calls = calls;
    out.done = j.at("done").boolean(false);
    if (out.done) {
        out.done_reason = j.get_str("done_reason");
        out.prompt_tokens = j.at("prompt_eval_count").integer(-1);
        out.output_tokens = j.at("eval_count").integer(-1);
    }
    return true;
}

void split_lines(std::string& pending, std::string_view chunk, const std::function<void(const std::string&)>& on_line) {
    pending.append(chunk.data(), chunk.size());
    size_t start = 0;
    for (size_t nl; (nl = pending.find('\n', start)) != std::string::npos; start = nl + 1) {
        std::string line = pending.substr(start, nl - start);
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (!line.empty()) on_line(line);
    }
    pending.erase(0, start);
}

}  // namespace aether
