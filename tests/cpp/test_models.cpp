// Tests for the models on this PC: ids, the models folder, Ollama's replies and the request
// Aether sends to Ollama. Pure functions only: no network, no model file.
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include "config.h"
#include "json.h"
#include "local_engine.h"
#include "local_models.h"

using namespace aether;
namespace fs = std::filesystem;

static int g_checks = 0;
static int g_failed = 0;

#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

static Json parse(const std::string& text) {
    Json j;
    Json::parse(text, j);
    return j;
}

static void test_ids() {
    CHECK(config::is_local_model_id("local:gguf:qwen3-8b-Q4_K_M.gguf"));
    CHECK(config::is_local_model_id("local:ollama:llama3.2:latest"));
    CHECK(config::is_local_model_id("local:ollama:hf.co/user/model:Q4"));
    CHECK(config::is_local_model_id("local:gguf:My Model (2).gguf"));
    CHECK(!config::is_local_model_id("local:gguf:"));
    CHECK(!config::is_local_model_id("local:gguf:../secret.gguf"));
    CHECK(!config::is_local_model_id("local:gguf:..\\secret.gguf"));
    CHECK(!config::is_local_model_id("local:gguf:/etc/passwd"));
    CHECK(!config::is_local_model_id("local:gguf:C:\\models\\x.gguf"));
    CHECK(!config::is_local_model_id("local:gguf:caf\xc3\xa9.gguf"));  // non-ASCII is refused
    CHECK(!config::is_local_model_id("local:other:x"));
    CHECK(!config::is_local_model_id("claude-haiku-5-5"));
    CHECK(!config::is_local_model_id(std::string("local:ollama:") + std::string(250, 'a')));
    // A local id is a valid model, so the chat keeps it; a made-up Claude name is still refused.
    CHECK(config::is_model("local:ollama:llama3.2:latest"));
    CHECK(config::is_model("claude-haiku-5-5"));
    CHECK(!config::is_model("gpt-4"));
}

static void test_scan() {
    fs::path dir = fs::temp_directory_path() / "aether_models_test";
    fs::remove_all(dir);
    fs::create_directories(dir);
    { std::ofstream(dir / "zeta.gguf") << std::string(3000, 'x'); }
    { std::ofstream(dir / "Alpha.GGUF") << "x"; }     // extension is case-insensitive
    { std::ofstream(dir / "notes.txt") << "x"; }      // not a model
    { std::ofstream(dir / "caf\xc3\xa9.gguf") << "x"; }  // non-ASCII name is skipped
    fs::create_directories(dir / "subfolder.gguf");   // a folder is not a model
    std::vector<LocalModel> found = scan_gguf_models(dir);
    CHECK(found.size() == 2);
    if (found.size() == 2) {
        CHECK(found[0].file == "Alpha.GGUF");           // sorted by name, uppercase first
        CHECK(found[0].id == "local:gguf:Alpha.GGUF");
        CHECK(found[0].label == "Alpha");
        CHECK(found[1].file == "zeta.gguf");
        // 3000 bytes of 'x' is not a GGUF file, so it is listed greyed out with the reason.
        CHECK(found[1].note == "on this PC, 0.0 GB · not supported yet");
        CHECK(!found[1].readable);
    }
    CHECK(scan_gguf_models(dir / "missing").empty());
    fs::remove_all(dir);
}

static void test_ollama_names() {
    std::vector<std::string> names = parse_ollama_tags(R"({"models":[{"name":"llama3.2:latest"},{"name":""},{"model":"x"},{"name":"qwen3:8b"}]})");
    CHECK(names.size() == 2 && names[0] == "llama3.2:latest" && names[1] == "qwen3:8b");
    CHECK(parse_ollama_tags("not json").empty());
    CHECK(parse_ollama_tags(R"({"models":"none"})").empty());
    CHECK(parse_ollama_tags("{}").empty());

    std::vector<LocalModel> entries = ollama_entries({"qwen3:8b", "bad/../name", "llama3.2:latest"});
    CHECK(entries.size() == 2);
    if (entries.size() == 2) {
        CHECK(entries[0].id == "local:ollama:qwen3:8b");
        CHECK(entries[0].ollama_name == "qwen3:8b");
        CHECK(entries[0].label == "qwen3:8b");
        CHECK(entries[1].ollama_name == "llama3.2:latest");
    }
}

static void test_chat_body() {
    Json req = parse(R"({"model":"local:ollama:qwen3:8b","system":"Be brief.","max_tokens":300,)"
                     R"("messages":[{"role":"user","content":"Hi"},{"role":"assistant","content":"Hello"}]})");
    Json body = ollama_chat_body(req, "qwen3:8b");
    CHECK(body.get_str("model") == "qwen3:8b");
    CHECK(body.at("stream").boolean(false) == true);
    CHECK(body.at("options").at("num_predict").integer(0) == 300);
    const Json& msgs = body.at("messages");
    CHECK(msgs.items().size() == 3);
    if (msgs.items().size() == 3) {
        CHECK(msgs.items()[0].get_str("role") == "system");
        CHECK(msgs.items()[0].get_str("content") == "Be brief.");
        CHECK(msgs.items()[1].get_str("role") == "user");
        CHECK(msgs.items()[2].get_str("content") == "Hello");
    }
    // No max_tokens: the default cap. Too large: capped. No system: no system message.
    Json bare = parse(R"({"messages":[{"role":"user","content":"Hi"}],"max_tokens":99999})");
    Json capped = ollama_chat_body(bare, "m");
    CHECK(capped.at("options").at("num_predict").integer(0) == LocalEngine::kMaxNewTokens);
    CHECK(capped.at("messages").items().size() == 1);
}

static void test_lines() {
    OllamaPiece p;
    CHECK(parse_ollama_line(R"({"model":"m","message":{"role":"assistant","content":"Hel"},"done":false})", p));
    CHECK(p.text == "Hel" && !p.done && p.error.empty());
    OllamaPiece end;
    CHECK(parse_ollama_line(R"({"message":{"content":""},"done":true,"done_reason":"length","prompt_eval_count":26,"eval_count":12})", end));
    CHECK(end.done && end.done_reason == "length" && end.prompt_tokens == 26 && end.output_tokens == 12);
    OllamaPiece err;
    CHECK(parse_ollama_line(R"({"error":"model 'x' not found"})", err));
    CHECK(err.error == "model 'x' not found");
    OllamaPiece junk;
    CHECK(!parse_ollama_line("not json", junk));
    CHECK(!parse_ollama_line("[1,2]", junk));

    // Lines split across chunks, a blank line and CRLF are handled.
    std::string pending;
    std::vector<std::string> got;
    auto keep = [&](const std::string& line) { got.push_back(line); };
    split_lines(pending, "{\"a\":1}\r\n{\"b", keep);
    CHECK(got.size() == 1 && got[0] == "{\"a\":1}");
    CHECK(pending == "{\"b");
    split_lines(pending, "\":2}\n\n{\"c\":3}", keep);
    CHECK(got.size() == 2 && got[1] == "{\"b\":2}");
    CHECK(pending == "{\"c\":3}");
    split_lines(pending, "\n", keep);
    CHECK(got.size() == 3 && got[2] == "{\"c\":3}");
    CHECK(pending.empty());
}

int main() {
    test_ids();
    test_scan();
    test_ollama_names();
    test_chat_body();
    test_lines();
    if (g_failed) {
        std::printf("%d of %d checks FAILED\n", g_failed, g_checks);
        return 1;
    }
    std::printf("MODELS OK (%d checks)\n", g_checks);
    return 0;
}
