#include "messages.h"

#include <deque>
#include <set>
#include <vector>

#include "store.h"
#include "util.h"

namespace aether {

const char* sniff_image(std::string_view raw) {
    if (raw.substr(0, 8) == std::string_view("\x89PNG\r\n\x1a\n", 8)) return "png";
    if (raw.substr(0, 3) == std::string_view("\xff\xd8\xff", 3)) return "jpg";
    if (raw.substr(0, 6) == "GIF87a" || raw.substr(0, 6) == "GIF89a") return "gif";
    if (raw.size() >= 12 && raw.substr(0, 4) == "RIFF" && raw.substr(8, 4) == "WEBP") return "webp";
    return nullptr;
}

std::string media_type(std::string_view ext) {
    if (ext == "jpg") return "image/jpeg";
    return "image/" + std::string(ext);
}

namespace {

struct Turn {
    std::string role;
    Json content = Json::array();
    size_t chars = 0;
};

Json text_block(std::string text) {
    Json b = Json::object();
    b.set("type", "text");
    b.set("text", std::move(text));
    return b;
}

void merge(std::deque<Turn>& out, const std::string& role, std::vector<Json> blocks) {
    if (out.empty() || out.back().role != role) {
        out.emplace_back();
        out.back().role = role;
    }
    Turn& t = out.back();
    for (Json& b : blocks) {
        if (b.get_str("type") == "text") t.chars += utf8_count(b.get_str("text"));
        t.content.push(std::move(b));
    }
}

// True when Claude refused the request that this user message started. Sending its images
// again would fail the same way, and the chat could never be used again.
bool was_refused(const std::vector<Json>& messages, size_t user) {
    if (user + 1 >= messages.size()) return false;
    const Json& reply = messages[user + 1];
    std::string kind = reply.get_str("errorKind");
    return reply.get_str("role") == "assistant" && reply.get_str("text").empty() &&
           (kind == "bad_request" || kind == "too_large");
}

// Drops the oldest turns while the text is over the limit, and always starts with a user turn.
void trim_history(std::deque<Turn>& out, size_t limit) {
    size_t total = 0;
    for (const Turn& t : out) total += t.chars;
    while (total > limit && out.size() > 2) {
        total -= out.front().chars;
        out.pop_front();
        while (out.size() > 1 && out.front().role != "user") {
            total -= out.front().chars;
            out.pop_front();
        }
    }
    while (!out.empty() && out.front().role != "user") out.pop_front();
}

}  // namespace

Json build_api_messages(const Json& messages, const ImageLoader& load_image, size_t image_turns, size_t max_chars) {
    std::vector<size_t> user_positions;
    for (size_t i = 0; i < messages.items().size(); ++i) {
        if (messages.items()[i].get_str("role") == "user") user_positions.push_back(i);
    }
    std::set<size_t> keep_images;
    size_t first = user_positions.size() > image_turns ? user_positions.size() - image_turns : 0;
    for (size_t k = first; k < user_positions.size(); ++k) keep_images.insert(user_positions[k]);

    std::deque<Turn> out;
    for (size_t i = 0; i < messages.items().size(); ++i) {
        const Json& message = messages.items()[i];
        std::string role = message.get_str("role");
        std::string text = message.get_str("text");
        if (role == "assistant") {
            if (!trim(text).empty()) merge(out, "assistant", {text_block(text)});
            continue;
        }
        if (role != "user") continue;
        std::vector<Json> blocks;
        std::string notes;
        const auto note = [&](const std::string& line) {
            if (!notes.empty()) notes += '\n';
            notes += line;
        };
        for (const Json& att : message.at("attachments").items()) {
            std::string name = att.get_str("name", "image");
            if (!keep_images.count(i)) {
                note("[image from an earlier message left out: " + name + "]");
                continue;
            }
            if (was_refused(messages.items(), i)) {
                note("[image left out because Claude refused that message: " + name + "]");
                continue;
            }
            auto loaded = load_image(att.get_str("id"));
            if (!loaded) {
                note("[image no longer available: " + name + "]");
                continue;
            }
            Json source = Json::object();
            source.set("type", "base64");
            source.set("media_type", loaded->first);
            source.set("data", std::move(loaded->second));
            Json block = Json::object();
            block.set("type", "image");
            block.set("source", std::move(source));
            blocks.push_back(std::move(block));
        }
        if (!trim(text).empty()) blocks.push_back(text_block(text));
        if (!notes.empty()) blocks.push_back(text_block(notes));
        if (!blocks.empty()) merge(out, "user", std::move(blocks));
    }
    while (!out.empty() && out.front().role != "user") out.pop_front();
    trim_history(out, max_chars);

    Json result = Json::array();
    for (Turn& t : out) {
        Json m = Json::object();
        m.set("role", t.role);
        m.set("content", std::move(t.content));
        result.push(std::move(m));
    }
    return result;
}

std::string title_from(std::string_view text) {
    std::string_view line;
    size_t start = 0;
    while (start <= text.size()) {
        size_t end = text.find_first_of("\r\n", start);
        if (end == std::string_view::npos) end = text.size();
        std::string_view candidate = text.substr(start, end - start);
        if (!trim(candidate).empty()) {
            line = candidate;
            break;
        }
        start = end + 1;
    }
    size_t i = 0;
    while (i < line.size()) {
        char c = line[i];
        if (c == '#' || c == '>' || c == '*' || c == '-' || c == '`' || c == ' ' || c == '\t') ++i;
        else break;
    }
    std::string first = trim(line.substr(i));
    if (first.empty()) return kNewChatTitle;
    if (utf8_count(first) <= 48) return first;
    return rtrim(utf8_prefix(first, 47)) + "\xE2\x80\xA6";  // ellipsis
}

static bool is_hidden_cp(uint32_t cp) {
    return cp < 0x20 || (cp >= 0x7F && cp <= 0x9F) || (cp >= 0x200B && cp <= 0x200F) || (cp >= 0x2028 && cp <= 0x202E) ||
           (cp >= 0x2066 && cp <= 0x2069) || cp == 0xFEFF || cp == 0xFFFFFFFF;
}

// Drops control, zero-width and text-direction characters.
static std::string visible_only(std::string_view raw) {
    std::string kept;
    size_t i = 0;
    while (i < raw.size()) {
        uint32_t cp = utf8_next(raw, i);
        if (!is_hidden_cp(cp)) utf8_append(kept, cp);
    }
    return kept;
}

std::string clean_name(const Json* value) {
    std::string text = trim(visible_only(value && value->is_string() ? value->str() : "image"));
    if (text.empty()) text = "image";
    return utf8_prefix(text, 80);
}

std::string clean_line(std::string_view raw, size_t max_chars) {
    return rtrim(utf8_prefix(visible_only(collapse_spaces(raw)), max_chars));
}

std::string source_host(std::string_view url) {
    size_t start = url.find("://");
    start = start == std::string_view::npos ? 0 : start + 3;
    const size_t end = url.find_first_of("/?#", start);
    std::string host(url.substr(start, end == std::string_view::npos ? std::string_view::npos : end - start));
    for (char& c : host) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c + 32);
    }
    if (!host.empty() && host.front() == '[') {
        const size_t close = host.find(']');  // an IPv6 address: the port, if any, comes after the bracket
        if (close != std::string::npos) host.erase(close + 1);
    } else {
        const size_t colon = host.rfind(':');
        if (colon != std::string::npos) host.erase(colon);
    }
    // "www.example.com" is shown as "example.com", but "www.com" is a name of its own
    if (host.compare(0, 4, "www.") == 0 && host.find('.', 4) != std::string::npos) host.erase(0, 4);
    return host;
}

bool clean_source(std::string_view url, std::string_view title, std::string& safe_url, std::string& safe_title) {
    const std::string address = trim(url);
    if (address.empty() || address.size() > config::kMaxSourceUrlChars || !utf8_valid(address)) return false;
    size_t scheme = 0;
    if (find_ci(address, "https://") == 0) {
        scheme = 8;
    } else if (find_ci(address, "http://") == 0) {
        scheme = 7;
    } else {
        return false;
    }
    for (const char raw : address) {
        const unsigned char c = static_cast<unsigned char>(raw);
        if (c <= 0x20 || c == 0x7F || c == '"' || c == '<' || c == '>' || c == '\\') return false;
    }
    const size_t end = address.find_first_of("/?#", scheme);
    const std::string authority = address.substr(scheme, end == std::string::npos ? std::string::npos : end - scheme);
    if (authority.empty() || authority.find('@') != std::string::npos) return false;
    if (source_host(address).empty()) return false;
    safe_url = address;
    safe_title = clean_line(title, config::kMaxSourceTitleChars);
    if (safe_title.empty()) safe_title = source_host(address);
    return true;
}

std::string clean_bot_name(std::string_view raw) { return clean_line(raw, config::kMaxBotNameChars); }

std::string bot_instructions(const Json& bot, std::string_view lightning) {
    const Json& own = bot.at("instructions");
    if (own.is_string()) return trim(own.str());
    return bot.get_str("builtin") == "lightning" ? trim(lightning) : std::string();
}

std::string compose_instructions(const Json& bot, const Json& lightning_bot, std::string_view lightning) {
    const std::string own = bot_instructions(bot, lightning);
    const Json& on = bot.at("lightning");
    if (bot.get_str("builtin") == "lightning" || !on.is_bool() || !on.boolean()) return own;
    // Lightning as it is now: what its owner wrote in the editor, or the built-in text.
    const std::string base = lightning_bot.is_object() ? bot_instructions(lightning_bot, lightning) : trim(lightning);
    if (base.empty()) return own;  // Lightning has been emptied on purpose: there is nothing to build on
    std::string out = base;
    out += "\n\nYou are called \"" + bot.get_str("name") +
           "\", not Lightning; the text above is Lightning's way of working, which you share.";
    if (!own.empty()) {
        out += " Your own instructions follow. Where they differ from the text above, follow your own.\n\n";
        out += own;
    }
    return out;
}

}  // namespace aether
