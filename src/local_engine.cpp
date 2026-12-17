#include "local_engine.h"

#include "config.h"

#include <algorithm>
#include <chrono>
#include <cstring>

#include "chat.h"
#include "model.h"
#include "sampler.h"

namespace aether {

namespace {

const char kCallEnd[] = "</tool_call>";
const char kCallStart[] = "<tool_call>";

std::string text_of(const Json& content) {
    if (content.is_string()) return content.str();
    std::string out;
    if (!content.is_array()) return out;
    for (const Json& block : content.items()) {
        std::string type = block.get_str("type");
        std::string piece;
        if (type == "text") piece = block.get_str("text");
        else if (type == "image") piece = "[image]";
        if (piece.empty()) continue;
        if (!out.empty()) out += "\n";
        out += piece;
    }
    return out;
}

// Replaces every byte sequence that is not UTF-8 with U+FFFD, so the page always gets valid text.
std::string sanitize_utf8(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    size_t i = 0;
    while (i < s.size()) {
        unsigned char c = static_cast<unsigned char>(s[i]);
        size_t need = c < 0x80 ? 0 : ((c & 0xE0) == 0xC0 && c >= 0xC2) ? 1 : (c & 0xF0) == 0xE0 ? 2
                    : ((c & 0xF8) == 0xF0 && c <= 0xF4) ? 3 : 99;
        bool ok = need != 99 && need != 0 && i + need < s.size();
        if (ok) {
            for (size_t k = 1; k <= need; k++) {
                if ((static_cast<unsigned char>(s[i + k]) & 0xC0) != 0x80) ok = false;
            }
        }
        if (need == 0) {
            out += s[i];
            i++;
        } else if (ok) {
            out.append(s, i, need + 1);
            i += need + 1;
        } else {
            out += "\xEF\xBF\xBD";
            i++;
        }
    }
    return out;
}

// Replaces a cut-off UTF-8 sequence at the end with U+FFFD, so the text stays valid JSON.
std::string fix_utf8_tail(const std::string& s) {
    size_t n = s.size();
    for (size_t back = 1; back <= 3 && back <= n; back++) {
        unsigned char c = static_cast<unsigned char>(s[n - back]);
        if ((c & 0xC0) == 0x80) continue;  // a continuation byte: keep looking for its lead
        size_t need = (c & 0xE0) == 0xC0 ? 2 : (c & 0xF0) == 0xE0 ? 3 : (c & 0xF8) == 0xF0 ? 4 : 1;
        if (need > back) return s.substr(0, n - back) + "\xEF\xBF\xBD";
        break;
    }
    return s;
}

}  // namespace

LocalEngine::LocalEngine() = default;
LocalEngine::~LocalEngine() = default;

bool LocalEngine::load(const std::string& path, bool stream, std::string& error, int memory_budget_mb) {
    auto model = std::make_unique<tide::Model>();
    tide::LoadOptions opts;
    // --stream: read the chosen weights from disk ahead of use. A model that fits in RAM runs
    // the same either way; this matters only for a model larger than RAM.
    opts.prefetch = true;
    opts.memory_budget_mb = memory_budget_mb < 0 ? aether::config::kLocalMemoryBudgetMb : memory_budget_mb;
    opts.n_ctx = kContextTokens;  // capped by what the model was trained for
    (void)stream;
    if (!model->load(path, opts, error)) return false;
    model_ = std::move(model);
    return true;
}

std::string LocalEngine::name() const {
    if (!model_) return {};
    std::string n = model_->file().get_str("general.name");
    return n.empty() ? std::string("Local model") : n;
}

std::vector<PlainMessage> plain_messages(const Json& body, std::string* system_out) {
    std::vector<PlainMessage> out;
    if (system_out) *system_out = text_of(body.at("system"));
    for (const Json& m : body.at("messages").items()) {
        std::string role = m.get_str("role");
        if (role != "user" && role != "assistant") role = "user";
        out.push_back({role, text_of(m.at("content"))});
    }
    return out;
}

size_t safe_to_emit(const std::string& text) {
    size_t n = text.size();
    // A tail that could still become "<tool_call>" waits for the next piece.
    const size_t tag = sizeof(kCallStart) - 1;
    for (size_t k = std::min(tag - 1, n); k >= 1; k--) {
        if (text.compare(n - k, k, kCallStart, k) == 0) {
            n -= k;
            break;
        }
    }
    // An unfinished UTF-8 character waits too.
    for (size_t back = 1; back <= 3 && back <= n; back++) {
        unsigned char c = static_cast<unsigned char>(text[n - back]);
        if ((c & 0xC0) == 0x80) continue;
        size_t need = (c & 0xE0) == 0xC0 ? 2 : (c & 0xF0) == 0xE0 ? 3 : (c & 0xF8) == 0xF0 ? 4 : 1;
        if (need > back) n -= back;
        break;
    }
    return n;
}

std::string web_search_tool_json() {
    return "{\"type\":\"function\",\"function\":{\"name\":\"web_search\","
           "\"description\":\"Search the web for current facts. Use it when the answer may have changed "
           "or you are not sure.\",\"parameters\":{\"type\":\"object\",\"properties\":{\"query\":{\"type\":"
           "\"string\",\"description\":\"What to search for\"}},\"required\":[\"query\"]}}}";
}

bool parse_tool_call(const std::string& call, std::string& name, Json& arguments) {
    Json j;
    if (!Json::parse(call, j)) return false;
    std::string n = j.get_str("name");
    const Json& args = j.at("arguments");
    if (n.empty() || n.size() > 64 || !args.is_object()) return false;
    name = n;
    arguments = args;
    return true;
}

// A web search needs a query of 1 to 300 characters.
static bool valid_search_args(const Json& args) {
    const std::string query = args.get_str("query");
    return !query.empty() && query.size() <= 300;
}

bool parse_search_call(const std::string& call, std::string& query) {
    std::string name;
    Json args;
    if (!parse_tool_call(call, name, args) || name != "web_search" || !valid_search_args(args)) return false;
    query = args.get_str("query");
    return true;
}

int messages_to_drop(size_t message_count, const std::function<size_t(size_t dropped)>& count, size_t limit) {
    if (count(0) <= limit) return 0;
    if (message_count <= 1) return -1;
    // Dropping more never makes it longer, so the fewest that fit is found by halving.
    size_t lo = 1, hi = message_count - 1;  // the newest message always stays
    if (count(hi) > limit) return -1;
    while (lo < hi) {
        size_t mid = lo + (hi - lo) / 2;
        if (count(mid) <= limit) hi = mid;
        else lo = mid + 1;
    }
    return static_cast<int>(lo);
}

const LocalEngine::AgentTool* LocalEngine::find_tool(const std::vector<AgentTool>& list, const std::string& name) const {
    for (const AgentTool& t : list) {
        if (t.name == name) return &t;
    }
    return nullptr;
}

std::optional<UpstreamError> LocalEngine::ping() {
    std::lock_guard<std::mutex> guard(lock_);
    if (!model_) return UpstreamError{"local", "No model file is loaded. Start Aether with --model <file.gguf>."};
    model_->truncate(0);
    if (!model_->eval({model_->vocab().bos() >= 0 ? model_->vocab().bos() : 0})) {
        return UpstreamError{"other", "The model could not run its first step."};
    }
    model_->truncate(0);
    return std::nullopt;
}

std::optional<UpstreamError> LocalEngine::stream(const Json& body, const std::function<bool(const std::string&)>& on_text,
                                                 const std::function<bool()>& cancelled, Usage& usage,
                                                 const std::vector<AgentTool>* given_tools) {
    std::lock_guard<std::mutex> guard(lock_);
    if (!model_) return UpstreamError{"local", "No model file is loaded. Start Aether with --model <file.gguf>."};

    std::string system;
    std::vector<PlainMessage> plain = plain_messages(body, &system);
    std::vector<tide::ChatMessage> chat;
    if (!system.empty()) chat.push_back({"system", system});
    const size_t first_turn = chat.size();
    for (const PlainMessage& m : plain) chat.push_back({m.role, m.content});

    tide::ChatOptions opts;
    if (!tide::detect_format(model_->vocab(), opts.format)) {
        return UpstreamError{"local", "This model's chat format is not one Aether knows yet."};
    }
    const std::string& arch = model_->hp().arch;
    opts.no_think = arch == "qwen3" || arch == "qwen3moe";
    const bool builtin_search = given_tools == nullptr;
    const std::vector<AgentTool>& tools = given_tools ? *given_tools : extra_tools_;
    const int max_calls = given_tools ? kMaxToolCalls : kMaxSearches;
    if (builtin_search) opts.tools.push_back(web_search_tool_json());
    for (const AgentTool& t : tools) opts.tools.push_back(t.definition);

    long long asked = body.at("max_tokens").integer(kMaxNewTokens);
    const int budget = static_cast<int>(asked < 1 ? kMaxNewTokens : (asked > kMaxNewTokens ? kMaxNewTokens : asked));

    // A long chat is cut from the oldest end so it fits the model's memory with room for the answer.
    // The newest message always stays, and the cut never starts on a reply.
    if (script_.empty()) {
        const size_t limit = static_cast<size_t>(std::max(256, model_->n_ctx() - budget - 64));
        const size_t turns = chat.size() - first_turn;
        const auto count = [&](size_t dropped) {
            std::vector<tide::ChatMessage> rest(chat.begin(), chat.begin() + static_cast<long>(first_turn));
            size_t from = first_turn + dropped;
            while (from < chat.size() - 1 && chat[from].role != "user") ++from;
            rest.insert(rest.end(), chat.begin() + static_cast<long>(from), chat.end());
            return model_->vocab().tokenize(tide::render_chat(rest, opts), true).size();
        };
        int drop = messages_to_drop(turns, count, limit);
        if (drop < 0) {
            return UpstreamError{"too_large", "This message is too long for the local model. Send a shorter one, or "
                                              "pick a Claude model."};
        }
        if (drop > 0) {
            size_t from = first_turn + static_cast<size_t>(drop);
            while (from < chat.size() - 1 && chat[from].role != "user") ++from;
            chat.erase(chat.begin() + static_cast<long>(first_turn), chat.begin() + static_cast<long>(from));
        }
    }

    tide::SampleParams sp;
    sp.temperature = 0.7f;
    sp.top_k = 20;
    sp.top_p = 0.8f;
    sp.repeat_penalty = 1.05f;
    sp.seed = seed_ ? seed_
                    : static_cast<unsigned long long>(std::chrono::steady_clock::now().time_since_epoch().count());
    tide::Sampler sampler(sp);

    const bool scripted = !script_.empty();
    script_round_ = 0;
    script_pos_ = 0;
    int searches = 0;
    int made = 0;
    long long prompt_tokens = -1;
    std::string stop_reason = "end_turn";

    for (;;) {
        std::vector<int> toks = model_->vocab().tokenize(tide::render_chat(chat, opts), true);
        // Tool results pile up over a reply: the oldest ones are left out first when room runs short.
        for (size_t k = 0; !scripted && k < chat.size() &&
                           toks.size() + static_cast<size_t>(budget - made) + 64 > static_cast<size_t>(model_->n_ctx());
             ++k) {
            if (chat[k].role != "tool" || chat[k].content.size() < 100) continue;
            chat[k].content = "[This older tool result was left out to save room.]";
            toks = model_->vocab().tokenize(tide::render_chat(chat, opts), true);
        }
        if (prompt_tokens < 0) prompt_tokens = static_cast<long long>(toks.size());
        model_->truncate(0);
        if (!scripted && !model_->eval(toks)) {
            return UpstreamError{"too_large", "This chat is too long for the local model. Start a new chat."};
        }
        std::vector<int> history = toks;
        std::string round;  // what the model wrote this time
        size_t sent = 0;    // bytes of round already passed on
        bool searched = false;
        std::string tool_name;
        Json tool_args;

        while (made < budget) {
            if (cancelled && cancelled()) {
                usage.stop_reason = "stopped";
                usage.output_tokens = made;
                usage.input_tokens = prompt_tokens;
                return std::nullopt;
            }
            int id = -1;
            std::string piece;
            if (scripted) {
                if (script_round_ >= script_.size() || script_pos_ >= script_[script_round_].size()) break;
                piece = std::string(1, script_[script_round_][script_pos_++]);
            } else {
                id = sampler.sample(model_->logits(), history);
                if (model_->vocab().is_end(id)) break;
                piece = model_->vocab().piece(id);
                history.push_back(id);
            }
            made++;
            round += piece;

            size_t at = round.find(kCallStart, sent);
            size_t end = at == std::string::npos ? std::string::npos : round.find(kCallEnd, at);
            if (end != std::string::npos) {
                // Everything before the call is answer text; the call itself is not shown.
                std::string before = round.substr(sent, at - sent);
                before = sanitize_utf8(before);
                if (!before.empty() && !on_text(before)) {
                    usage.stop_reason = "stopped";
                    return std::nullopt;
                }
                sent = at;
                std::string call;
                std::string raw = round.substr(at, end + sizeof(kCallEnd) - 1 - at);
                tide::find_tool_call(raw, call);
                if (searches < max_calls && parse_tool_call(call, tool_name, tool_args) &&
                    (builtin_search && tool_name == "web_search" ? valid_search_args(tool_args)
                                                                 : find_tool(tools, tool_name) != nullptr)) {
                    searched = true;
                    round.resize(end + sizeof(kCallEnd) - 1);
                } else {
                    round.resize(at);  // a call we will not run is dropped, not shown
                }
                break;
            }
            // Hold everything from the start of a call that is still being written.
            size_t limit = at != std::string::npos ? at : sent + safe_to_emit(round.substr(sent));
            if (limit > sent) {
                std::string piece = sanitize_utf8(round.substr(sent, limit - sent));
                if (!on_text(piece)) {
                    usage.stop_reason = "stopped";
                    return std::nullopt;
                }
                sent = limit;
            }
            if (!scripted && !model_->eval({id})) {
                return UpstreamError{"too_large", "This chat is too long for the local model. Start a new chat."};
            }
        }

        if (!searched) {
            // Pass on whatever is left, minus any cut-off character.
            size_t unfinished = round.find(kCallStart, sent);  // a call the model never closed is not shown
            if (unfinished != std::string::npos) round.resize(unfinished);
            std::string rest = sanitize_utf8(fix_utf8_tail(round.substr(sent)));
            if (!rest.empty() && !on_text(rest)) {
                usage.stop_reason = "stopped";
                return std::nullopt;
            }
            stop_reason = made >= budget ? "max_tokens" : "end_turn";
            break;
        }

        // The model asked for a search: run it, show the user, and let the model read the answer.
        searches++;
        if (scripted) {
            script_round_++;
            script_pos_ = 0;
        }
        const bool is_search = builtin_search && tool_name == "web_search";
        const AgentTool* tool = is_search ? nullptr : find_tool(tools, tool_name);
        const std::string query = is_search ? tool_args.get_str("query") : std::string();
        const std::string line = is_search ? "Searched the web for \"" + query + "\""
                                 : (tool && tool->note) ? tool->note(tool_args)
                                                        : "Used the " + tool_name + " tool";
        const std::string note = "\n\n_" + line + "._\n\n";
        if (!on_text(note)) {
            usage.stop_reason = "stopped";
            return std::nullopt;
        }
        std::string error;
        std::optional<std::string> found;
        if (is_search) {
            found = search_ ? search_(query, error) : std::nullopt;
            if (!search_) error = "Web search is not set up.";
        } else if (tool) {
            found = tool->run(tool_args, error);
        } else {
            error = "No such tool.";
        }
        std::string result = found ? *found : (is_search ? "Search failed: " : "Tool failed: ") + error;
        // A tool result is cut so the next round still fits; the model is told it was cut.
        if (result.size() > 6000) result = fix_utf8_tail(result.substr(0, 6000)) + "\n[cut here]";
        chat.push_back({"assistant", round});
        chat.push_back({"tool", result});
        if (searches >= max_calls) {
            chat.push_back({"user", "That was the last tool call this reply can make. Answer now with what you have."});
        }
    }

    usage.stop_reason = stop_reason;
    usage.output_tokens = made;
    usage.input_tokens = prompt_tokens;
    return std::nullopt;
}

}  // namespace aether
