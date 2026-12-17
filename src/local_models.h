// The models on this PC that Aether can chat with: GGUF files in the models folder (run by Tide)
// and models Ollama has installed. Everything here is pure, so it runs and tests without a
// network: the HTTP calls to Ollama live in ollama.cpp.
#pragma once

#include <cstdint>
#include <filesystem>
#include <functional>
#include <string>
#include <string_view>
#include <vector>

#include "json.h"

namespace aether {

struct LocalModel {
    std::string id;     // "local:gguf:<file>" or "local:ollama:<name>"
    std::string label;  // what the picker shows
    std::string note;   // short second line in the picker
    std::string file;   // gguf only: the file name inside the folder
    std::string folder;  // gguf only: the folder the file is in (UTF-8)
    std::string ollama_name;  // ollama only: the name Ollama knows it by
    bool readable = true;     // false when Tide cannot read this file's number format (or its header)
    uint32_t unreadable_type = 0;  // the format that blocks it, or kHeaderDamaged
};

// Every .gguf file directly inside dir, sorted by name. Files whose names are not plain ASCII
// (or that are too long) are skipped. A missing folder gives an empty list.
// id_prefix, when set, goes before the file name in the id ("org/repo/file.gguf").
std::vector<LocalModel> scan_gguf_models(const std::filesystem::path& dir, const std::string& id_prefix = "");

// The folders to look in for GGUF files: the models folder first, then the folders listed in
// model-folders.txt (one per line, # for comments), then the default Nimbus and NotchAssistant
// folders when they exist. Missing folders are dropped and each folder is listed once.
std::vector<std::filesystem::path> model_folders(const std::filesystem::path& models_dir,
                                                 const std::filesystem::path& list_file,
                                                 const std::filesystem::path& home);

// Scans each folder in order. A file name that was already found in an earlier folder is skipped.
std::vector<LocalModel> scan_model_folders(const std::vector<std::filesystem::path>& folders);

// The entries for the names Ollama reports. Names that fail the id rules are skipped.
std::vector<LocalModel> ollama_entries(const std::vector<std::string>& names);

// The model names in a reply to GET /api/tags: {"models":[{"name":"..."}, ...]}.
std::vector<std::string> parse_ollama_tags(const std::string& text);

// An Ollama /api/chat body built from a Messages API body: the same messages, the system text
// first, streaming on, and the reply length as num_predict.
Json ollama_chat_body(const Json& request, const std::string& ollama_name);

// One line of Ollama's streamed reply.
struct OllamaPiece {
    std::string text;        // the words in this line
    std::string error;       // set when Ollama reports an error
    bool done = false;
    std::string done_reason; // "stop", "length", ... once done
    long long prompt_tokens = -1;
    long long output_tokens = -1;
    Json tool_calls = Json::array();  // [{function:{name, arguments}}] when the model asks for tools
};

// False if the line is not a JSON object.
bool parse_ollama_line(const std::string& line, OllamaPiece& out);

// Cuts complete lines out of pending + chunk and calls on_line for each (without the newline).
// What is left after the last newline stays in pending for the next chunk.
void split_lines(std::string& pending, std::string_view chunk, const std::function<void(const std::string&)>& on_line);

}  // namespace aether
