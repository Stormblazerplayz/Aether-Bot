#include "vocab.h"

#include <algorithm>
#include <climits>
#include <mutex>

#include "gguf.h"
#include "unicode_tables.h"

namespace tide {

namespace {

std::mutex g_cache_lock;  // the word cache is shared by every tokenize() call

template <size_t N>
bool in_ranges(const uni::Range (&r)[N], uint32_t cp) {
    size_t lo = 0, hi = N;
    while (lo < hi) {
        size_t mid = (lo + hi) / 2;
        if (cp < r[mid].lo) {
            hi = mid;
        } else if (cp > r[mid].hi) {
            lo = mid + 1;
        } else {
            return true;
        }
    }
    return false;
}

bool is_letter(uint32_t c) { return c < 0x80 ? ((c | 0x20) >= 'a' && (c | 0x20) <= 'z') : in_ranges(uni::kLetters, c); }
bool is_number(uint32_t c) { return c < 0x80 ? (c >= '0' && c <= '9') : in_ranges(uni::kNumbers, c); }
// Unicode White_Space.
bool is_space(uint32_t c) {
    return (c >= 0x09 && c <= 0x0D) || c == 0x20 || c == 0x85 || c == 0xA0 || c == 0x1680 ||
           (c >= 0x2000 && c <= 0x200A) || c == 0x2028 || c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000;
}
bool is_other(uint32_t c) { return !is_space(c) && !is_letter(c) && !is_number(c); }
bool is_newline(uint32_t c) { return c == '\r' || c == '\n'; }

// Decodes UTF-8 into code points, keeping where each one starts. A byte that is not valid
// UTF-8 becomes U+FFFD for the split rule, but keeps its own byte in the text.
void decode_utf8(const std::string& s, std::vector<uint32_t>& cps, std::vector<size_t>& at) {
    size_t i = 0;
    while (i < s.size()) {
        unsigned char c = static_cast<unsigned char>(s[i]);
        uint32_t cp = 0xFFFD;
        size_t len = 1;
        auto cont = [&](size_t k) { return i + k < s.size() && (static_cast<unsigned char>(s[i + k]) & 0xC0) == 0x80; };
        if (c < 0x80) {
            cp = c;
        } else if ((c & 0xE0) == 0xC0 && c >= 0xC2 && cont(1)) {
            cp = (c & 0x1Fu) << 6 | (static_cast<unsigned char>(s[i + 1]) & 0x3Fu);
            len = 2;
        } else if ((c & 0xF0) == 0xE0 && cont(1) && cont(2)) {
            cp = (c & 0x0Fu) << 12 | (static_cast<unsigned char>(s[i + 1]) & 0x3Fu) << 6 |
                 (static_cast<unsigned char>(s[i + 2]) & 0x3Fu);
            len = 3;
            if (cp < 0x800 || (cp >= 0xD800 && cp <= 0xDFFF)) {
                cp = 0xFFFD;
                len = 1;
            }
        } else if ((c & 0xF8) == 0xF0 && cont(1) && cont(2) && cont(3)) {
            cp = (c & 0x07u) << 18 | (static_cast<unsigned char>(s[i + 1]) & 0x3Fu) << 12 |
                 (static_cast<unsigned char>(s[i + 2]) & 0x3Fu) << 6 | (static_cast<unsigned char>(s[i + 3]) & 0x3Fu);
            len = 4;
            if (cp < 0x10000 || cp > 0x10FFFF) {
                cp = 0xFFFD;
                len = 1;
            }
        }
        cps.push_back(cp);
        at.push_back(i);
        i += len;
    }
    at.push_back(s.size());
}

void append_utf8(std::string& out, uint32_t cp) {
    if (cp < 0x80) {
        out += static_cast<char>(cp);
    } else if (cp < 0x800) {
        out += static_cast<char>(0xC0 | (cp >> 6));
        out += static_cast<char>(0x80 | (cp & 0x3F));
    } else if (cp < 0x10000) {
        out += static_cast<char>(0xE0 | (cp >> 12));
        out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
        out += static_cast<char>(0x80 | (cp & 0x3F));
    } else {
        out += static_cast<char>(0xF0 | (cp >> 18));
        out += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
        out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
        out += static_cast<char>(0x80 | (cp & 0x3F));
    }
}

// GPT-2's byte <-> printable character table: every byte gets a visible stand-in.
struct ByteTable {
    std::string enc[256];
    std::unordered_map<uint32_t, uint8_t> dec;
    ByteTable() {
        int n = 0;
        for (int b = 0; b < 256; b++) {
            bool keep = (b >= 33 && b <= 126) || (b >= 161 && b <= 172) || (b >= 174 && b <= 255);
            uint32_t cp = keep ? static_cast<uint32_t>(b) : static_cast<uint32_t>(256 + n++);
            append_utf8(enc[b], cp);
            dec[cp] = static_cast<uint8_t>(b);
        }
    }
};
const ByteTable& bytes() {
    static const ByteTable t;
    return t;
}

// The length of the piece starting at code point i, by the model's split rule.
size_t match_at(const std::vector<uint32_t>& c, size_t i, Vocab::Split split) {
    const size_t n = c.size();
    const bool modern = split != Vocab::Split::Gpt2;
    auto low = [&](size_t k) { return k < n ? (modern && c[k] < 0x80 ? (c[k] | 0x20) : c[k]) : 0u; };

    // 's 't 're 've 'm 'll 'd (any case, except in GPT-2's rule)
    if (c[i] == '\'' && i + 1 < n) {
        uint32_t a = low(i + 1), b = low(i + 2);
        if (a == 's' || a == 't' || a == 'm' || a == 'd') return 2;
        if (i + 2 < n && ((a == 'r' && b == 'e') || (a == 'v' && b == 'e') || (a == 'l' && b == 'l'))) return 3;
    }
    auto run = [&](size_t k, bool (*pred)(uint32_t)) {
        while (k < n && pred(c[k])) k++;
        return k;
    };
    if (modern) {
        // [^\r\n\p{L}\p{N}]?\p{L}+
        if (is_letter(c[i])) return run(i, is_letter) - i;
        if (!is_newline(c[i]) && !is_number(c[i]) && i + 1 < n && is_letter(c[i + 1])) return run(i + 1, is_letter) - i;
        // \p{N} (Qwen2) or \p{N}{1,3} (Llama 3)
        if (is_number(c[i])) {
            size_t most = split == Vocab::Split::Qwen2 ? 1 : 3, k = i;
            while (k < n && k - i < most && is_number(c[k])) k++;
            return k - i;
        }
        //  ?[^\s\p{L}\p{N}]+[\r\n]*
        size_t j = i + (c[i] == ' ' ? 1 : 0);
        if (j < n && is_other(c[j])) {
            size_t k = run(j, is_other);
            return run(k, is_newline) - i;
        }
        // \s*[\r\n]+ : whitespace up to and including its last line break
        if (is_space(c[i])) {
            size_t e = run(i, is_space), last = SIZE_MAX;
            for (size_t k = i; k < e; k++) {
                if (is_newline(c[k])) last = k;
            }
            if (last != SIZE_MAX) return last + 1 - i;
        }
    } else {
        size_t j = i + (c[i] == ' ' ? 1 : 0);
        if (j < n && is_letter(c[j])) return run(j, is_letter) - i;
        if (j < n && is_number(c[j])) return run(j, is_number) - i;
        if (j < n && is_other(c[j])) return run(j, is_other) - i;
    }
    if (is_space(c[i])) {
        size_t e = run(i, is_space);
        if (e == n) return e - i;          // \s+(?!\S) at the end of the text
        if (e - i >= 2) return e - 1 - i;  // \s+(?!\S): leave the last space for the next word
        return e - i;                      // \s+
    }
    return 1;
}

}  // namespace

bool Vocab::load(const Gguf& g, std::string& error) {
    std::string model = g.get_str("tokenizer.ggml.model");
    if (model != "gpt2") {
        error = model.empty() ? "the model file has no tokenizer"
                              : "the model's tokenizer (" + model + ") is not supported yet; Tide reads byte-level BPE models such as Qwen and Llama 3";
        return false;
    }
    std::string pre = g.get_str("tokenizer.ggml.pre", "default");
    if (pre == "qwen2" || pre == "deepseek-r1-qwen") {
        split_ = Split::Qwen2;
    } else if (pre == "llama3" || pre == "llama-bpe" || pre == "llama-v3" || pre == "smaug-bpe") {
        split_ = Split::Llama3;
    } else if (pre == "default" || pre == "gpt-2" || pre == "gpt2") {
        split_ = Split::Gpt2;
    } else {
        error = "the model's text splitting rule (" + pre + ") is not supported yet";
        return false;
    }
    const Meta* toks = g.meta("tokenizer.ggml.tokens");
    if (!toks || toks->kind != Meta::Arr || toks->arr.empty()) {
        error = "the model file has no token list";
        return false;
    }
    text_.reserve(toks->arr.size());
    for (const Meta& m : toks->arr) text_.push_back(m.s);
    type_.assign(text_.size(), 1);
    if (const Meta* types = g.meta("tokenizer.ggml.token_type")) {
        for (size_t i = 0; i < types->arr.size() && i < type_.size(); i++) type_[i] = static_cast<int>(types->arr[i].i);
    }
    ids_.reserve(text_.size());
    for (size_t i = 0; i < text_.size(); i++) ids_.emplace(text_[i], static_cast<int>(i));
    if (const Meta* merges = g.meta("tokenizer.ggml.merges")) {
        ranks_.reserve(merges->arr.size());
        for (size_t i = 0; i < merges->arr.size(); i++) ranks_.emplace(merges->arr[i].s, static_cast<int>(i));
    }
    for (size_t i = 0; i < text_.size(); i++) {
        if ((type_[i] == 3 || type_[i] == 4) && !text_[i].empty()) specials_.push_back(static_cast<int>(i));
    }
    for (int id : specials_) first_[static_cast<unsigned char>(text_[id][0])] = true;
    std::stable_sort(specials_.begin(), specials_.end(),
                     [&](int a, int b) { return text_[a].size() > text_[b].size(); });
    bos_ = static_cast<int>(g.get_int("tokenizer.ggml.bos_token_id", -1));
    eos_ = static_cast<int>(g.get_int("tokenizer.ggml.eos_token_id", -1));
    add_bos_ = g.get_int("tokenizer.ggml.add_bos_token", 0) != 0;
    auto end = [&](int id) {
        if (id >= 0 && id < size() && std::find(ends_.begin(), ends_.end(), id) == ends_.end()) ends_.push_back(id);
    };
    end(eos_);
    end(static_cast<int>(g.get_int("tokenizer.ggml.eot_token_id", -1)));
    end(static_cast<int>(g.get_int("tokenizer.ggml.eom_token_id", -1)));
    for (const char* t : {"<|im_end|>", "<|endoftext|>", "<|eot_id|>", "<|eom_id|>", "<|end|>", "<end_of_turn>"}) end(find(t));
    return true;
}

int Vocab::find(const std::string& token_text) const {
    auto it = ids_.find(token_text);
    return it == ids_.end() ? -1 : it->second;
}

bool Vocab::is_end(int id) const { return std::find(ends_.begin(), ends_.end(), id) != ends_.end(); }
bool Vocab::is_control(int id) const { return id >= 0 && id < size() && type_[id] == 3; }

std::vector<std::string> Vocab::pre_split(const std::string& text) const {
    std::vector<uint32_t> cps;
    std::vector<size_t> at;
    decode_utf8(text, cps, at);
    std::vector<std::string> out;
    size_t i = 0;
    while (i < cps.size()) {
        size_t len = match_at(cps, i, split_);
        out.push_back(text.substr(at[i], at[i + len] - at[i]));
        i += len;
    }
    return out;
}

void Vocab::encode_word(const std::string& word, std::vector<int>& out) const {
    {
        std::lock_guard<std::mutex> g(g_cache_lock);
        auto it = cache_.find(word);
        if (it != cache_.end()) {
            out.insert(out.end(), it->second.begin(), it->second.end());
            return;
        }
    }
    const ByteTable& bt = bytes();
    std::vector<std::string> sym;
    sym.reserve(word.size());
    for (unsigned char b : word) sym.push_back(bt.enc[b]);
    std::string key;
    while (sym.size() > 1) {
        int best = INT_MAX;
        size_t at = 0;
        for (size_t k = 0; k + 1 < sym.size(); k++) {
            key.assign(sym[k]).append(" ").append(sym[k + 1]);
            auto it = ranks_.find(key);
            if (it != ranks_.end() && it->second < best) {
                best = it->second;
                at = k;
            }
        }
        if (best == INT_MAX) break;
        // Merge every occurrence of the winning pair, left to right.
        std::string left = sym[at], right = sym[at + 1];
        std::vector<std::string> next;
        next.reserve(sym.size());
        for (size_t k = 0; k < sym.size(); k++) {
            if (k + 1 < sym.size() && sym[k] == left && sym[k + 1] == right) {
                next.push_back(left + right);
                k++;
            } else {
                next.push_back(std::move(sym[k]));
            }
        }
        sym.swap(next);
    }
    std::vector<int> ids;
    for (const std::string& s : sym) {
        int id = find(s);
        if (id >= 0) {
            ids.push_back(id);
            continue;
        }
        // Not in the vocabulary: fall back to one token per byte.
        std::vector<uint32_t> cps;
        std::vector<size_t> at;
        decode_utf8(s, cps, at);
        for (uint32_t cp : cps) {
            std::string one;
            append_utf8(one, cp);
            int b = find(one);
            if (b >= 0) ids.push_back(b);
        }
    }
    out.insert(out.end(), ids.begin(), ids.end());
    std::lock_guard<std::mutex> g(g_cache_lock);
    if (cache_.size() > 200000) cache_.clear();
    cache_.emplace(word, std::move(ids));
}

std::vector<int> Vocab::tokenize(const std::string& text, bool special) const {
    std::vector<int> out;
    auto plain = [&](const std::string& part) {
        for (const std::string& w : pre_split(part)) encode_word(w, out);
    };
    if (!special || specials_.empty()) {
        plain(text);
        return out;
    }
    size_t start = 0, i = 0;
    while (i < text.size()) {
        int hit = -1;
        if (first_[static_cast<unsigned char>(text[i])]) {
            for (int id : specials_) {
                const std::string& t = text_[id];
                if (text.compare(i, t.size(), t) == 0) {
                    hit = id;
                    break;
                }
            }
        }
        if (hit < 0) {
            i++;
            continue;
        }
        if (i > start) plain(text.substr(start, i - start));
        out.push_back(hit);
        i += text_[hit].size();
        start = i;
    }
    if (start < text.size()) plain(text.substr(start));
    return out;
}

std::string Vocab::piece(int id) const {
    if (id < 0 || id >= size()) return {};
    const std::string& t = text_[id];
    if (type_[id] == 3) return t;
    const ByteTable& bt = bytes();
    std::vector<uint32_t> cps;
    std::vector<size_t> at;
    decode_utf8(t, cps, at);
    std::string out;
    for (size_t k = 0; k < cps.size(); k++) {
        auto it = bt.dec.find(cps[k]);
        if (it != bt.dec.end()) {
            out += static_cast<char>(it->second);
        } else {
            out.append(t, at[k], at[k + 1] - at[k]);
        }
    }
    return out;
}

std::string Vocab::decode(const std::vector<int>& ids) const {
    std::string out;
    for (int id : ids) out += piece(id);
    return out;
}

}  // namespace tide
