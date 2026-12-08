#include "json.h"

#include <charconv>
#include <cmath>
#include <cstddef>
#include <cstdio>
#include <utility>

#include "util.h"

namespace aether {

static const Json kNull;
static constexpr int kMaxDepth = 64;

bool Json::truthy() const {
    switch (type_) {
        case Type::Null: return false;
        case Type::Bool: return bool_;
        case Type::Number: return num_ != 0;
        case Type::String: return !str_.empty();
        default: return !values_.empty();
    }
}

const Json* Json::find(std::string_view key) const {
    if (type_ != Type::Object) return nullptr;
    for (size_t i = 0; i < keys_.size(); ++i) {
        if (keys_[i] == key) return &values_[i];
    }
    return nullptr;
}

Json* Json::find(std::string_view key) { return const_cast<Json*>(static_cast<const Json*>(this)->find(key)); }

const Json& Json::at(std::string_view key) const {
    const Json* v = find(key);
    return v ? *v : kNull;
}

std::string Json::get_str(std::string_view key, std::string fallback) const {
    const Json* v = find(key);
    return v && v->is_string() ? v->str() : fallback;
}

Json& Json::set(std::string_view key, Json value) {
    if (type_ != Type::Object) *this = object();
    if (Json* existing = find(key)) {
        *existing = std::move(value);
        return *this;
    }
    keys_.emplace_back(key);
    values_.push_back(std::move(value));
    return *this;
}

void Json::erase(std::string_view key) {
    for (size_t i = 0; i < keys_.size(); ++i) {
        if (keys_[i] == key) {
            keys_.erase(keys_.begin() + static_cast<std::ptrdiff_t>(i));
            values_.erase(values_.begin() + static_cast<std::ptrdiff_t>(i));
            return;
        }
    }
}

// ---------------------------------------------------------------- output

static void write_string(std::string& out, const std::string& s) {
    out += '"';
    for (unsigned char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof buf, "\\u%04x", c);
                    out += buf;
                } else {
                    out += static_cast<char>(c);
                }
        }
    }
    out += '"';
}

void Json::write(std::string& out) const {
    switch (type_) {
        case Type::Null: out += "null"; break;
        case Type::Bool: out += bool_ ? "true" : "false"; break;
        case Type::Number: {
            if (is_int_) {
                out += std::to_string(int_);
            } else if (!std::isfinite(num_)) {
                out += "null";
            } else {
                char buf[40];
                std::snprintf(buf, sizeof buf, "%.17g", num_);
                out += buf;
            }
            break;
        }
        case Type::String: write_string(out, str_); break;
        case Type::Array:
            out += '[';
            for (size_t i = 0; i < values_.size(); ++i) {
                if (i) out += ',';
                values_[i].write(out);
            }
            out += ']';
            break;
        case Type::Object:
            out += '{';
            for (size_t i = 0; i < keys_.size(); ++i) {
                if (i) out += ',';
                write_string(out, keys_[i]);
                out += ':';
                values_[i].write(out);
            }
            out += '}';
            break;
    }
}

std::string Json::dump() const {
    std::string out;
    write(out);
    return out;
}

// ---------------------------------------------------------------- parsing

namespace {

struct Parser {
    std::string_view s;
    size_t i = 0;
    const char* error = nullptr;

    bool fail(const char* why) {
        if (!error) error = why;
        return false;
    }

    void ws() {
        while (i < s.size() && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) ++i;
    }

    bool literal(std::string_view word) {
        if (s.substr(i, word.size()) != word) return fail("bad literal");
        i += word.size();
        return true;
    }

    bool hex4(uint32_t& out) {
        if (i + 4 > s.size()) return fail("bad escape");
        out = 0;
        for (int k = 0; k < 4; ++k) {
            char c = s[i++];
            out <<= 4;
            if (c >= '0' && c <= '9') out |= c - '0';
            else if (c >= 'a' && c <= 'f') out |= c - 'a' + 10;
            else if (c >= 'A' && c <= 'F') out |= c - 'A' + 10;
            else return fail("bad escape");
        }
        return true;
    }

    bool string(std::string& out) {
        ++i;  // opening quote
        out.clear();
        while (true) {
            if (i >= s.size()) return fail("unterminated string");
            unsigned char c = static_cast<unsigned char>(s[i]);
            if (c == '"') {
                ++i;
                return true;
            }
            if (c < 0x20) return fail("control character in string");
            if (c == '\\') {
                ++i;
                if (i >= s.size()) return fail("bad escape");
                char e = s[i++];
                switch (e) {
                    case '"': out += '"'; break;
                    case '\\': out += '\\'; break;
                    case '/': out += '/'; break;
                    case 'b': out += '\b'; break;
                    case 'f': out += '\f'; break;
                    case 'n': out += '\n'; break;
                    case 'r': out += '\r'; break;
                    case 't': out += '\t'; break;
                    case 'u': {
                        uint32_t cp = 0;
                        if (!hex4(cp)) return false;
                        if (cp >= 0xD800 && cp <= 0xDBFF) {
                            uint32_t low = 0;
                            if (s.substr(i, 2) == "\\u") {
                                i += 2;
                                if (!hex4(low)) return false;
                            }
                            cp = (low >= 0xDC00 && low <= 0xDFFF) ? 0x10000 + ((cp - 0xD800) << 10) + (low - 0xDC00)
                                                                   : 0xFFFD;
                        } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
                            cp = 0xFFFD;
                        }
                        utf8_append(out, cp);
                        break;
                    }
                    default: return fail("bad escape");
                }
                continue;
            }
            if (c < 0x80) {
                out += static_cast<char>(c);
                ++i;
                continue;
            }
            size_t start = i;
            if (utf8_next(s, i) == 0xFFFFFFFF) return fail("invalid UTF-8");
            out.append(s.substr(start, i - start));
        }
    }

    bool digits() {
        size_t start = i;
        while (i < s.size() && s[i] >= '0' && s[i] <= '9') ++i;
        return i > start;
    }

    bool number(Json& out) {
        size_t start = i;
        bool integer = true;
        if (s[i] == '-') ++i;
        if (i < s.size() && s[i] == '0') {
            ++i;
        } else if (!digits()) {
            return fail("bad number");
        }
        if (i < s.size() && s[i] == '.') {
            integer = false;
            ++i;
            if (!digits()) return fail("bad number");
        }
        if (i < s.size() && (s[i] == 'e' || s[i] == 'E')) {
            integer = false;
            ++i;
            if (i < s.size() && (s[i] == '+' || s[i] == '-')) ++i;
            if (!digits()) return fail("bad number");
        }
        const char* first = s.data() + start;
        const char* last = s.data() + i;
        if (integer) {
            long long v = 0;
            auto r = std::from_chars(first, last, v);
            if (r.ec == std::errc() && r.ptr == last) {
                out = Json(v);
                return true;
            }
        }
        double d = 0;
        auto r = std::from_chars(first, last, d);
        if (r.ec != std::errc() || r.ptr != last) return fail("number out of range");
        out = Json(d);
        return true;
    }

    bool value(Json& out, int depth) {
        if (depth > kMaxDepth) return fail("too deeply nested");
        ws();
        if (i >= s.size()) return fail("unexpected end");
        char c = s[i];
        if (c == '{') {
            ++i;
            out = Json::object();
            ws();
            if (i < s.size() && s[i] == '}') {
                ++i;
                return true;
            }
            while (true) {
                ws();
                if (i >= s.size() || s[i] != '"') return fail("expected a key");
                std::string key;
                if (!string(key)) return false;
                ws();
                if (i >= s.size() || s[i] != ':') return fail("expected ':'");
                ++i;
                Json child;
                if (!value(child, depth + 1)) return false;
                out.set(key, std::move(child));
                ws();
                if (i < s.size() && s[i] == ',') {
                    ++i;
                    continue;
                }
                if (i < s.size() && s[i] == '}') {
                    ++i;
                    return true;
                }
                return fail("expected ',' or '}'");
            }
        }
        if (c == '[') {
            ++i;
            out = Json::array();
            ws();
            if (i < s.size() && s[i] == ']') {
                ++i;
                return true;
            }
            while (true) {
                Json child;
                if (!value(child, depth + 1)) return false;
                out.push(std::move(child));
                ws();
                if (i < s.size() && s[i] == ',') {
                    ++i;
                    continue;
                }
                if (i < s.size() && s[i] == ']') {
                    ++i;
                    return true;
                }
                return fail("expected ',' or ']'");
            }
        }
        if (c == '"') {
            std::string v;
            if (!string(v)) return false;
            out = Json(std::move(v));
            return true;
        }
        if (c == 't') {
            if (!literal("true")) return false;
            out = Json(true);
            return true;
        }
        if (c == 'f') {
            if (!literal("false")) return false;
            out = Json(false);
            return true;
        }
        if (c == 'n') {
            if (!literal("null")) return false;
            out = Json();
            return true;
        }
        if (c == '-' || (c >= '0' && c <= '9')) return number(out);
        return fail("unexpected character");
    }
};

}  // namespace

bool Json::parse(std::string_view text, Json& out, std::string* error) {
    if (text.substr(0, 3) == "\xEF\xBB\xBF") text.remove_prefix(3);
    Parser p{text};
    Json result;
    if (p.value(result, 0)) {
        p.ws();
        if (p.i != text.size()) p.fail("extra text after the value");
    }
    if (p.error) {
        if (error) *error = p.error;
        return false;
    }
    out = std::move(result);
    return true;
}

}  // namespace aether
