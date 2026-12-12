// Tide: turning text into tokens and back, using the vocabulary inside the model file.
//
// Byte-level BPE (the GPT-2 family: Qwen, Llama 3, and most new models). The text is first cut
// into pieces by the model's own split rule (its "pre-tokenizer"), then each piece is merged
// pair by pair in the order of the model's merge list.
#pragma once

#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

namespace tide {

class Gguf;

class Vocab {
public:
    enum class Split { Gpt2, Llama3, Qwen2 };

    bool load(const Gguf& g, std::string& error);

    // special: text like "<|im_start|>" becomes that one token rather than its letters.
    std::vector<int> tokenize(const std::string& text, bool special) const;
    std::string piece(int id) const;  // the bytes a token stands for
    std::string decode(const std::vector<int>& ids) const;

    int size() const { return static_cast<int>(text_.size()); }
    int bos() const { return bos_; }
    int eos() const { return eos_; }
    bool add_bos() const { return add_bos_; }
    bool is_end(int id) const;  // ends a turn
    int find(const std::string& token_text) const;  // -1 if there is no such token
    bool is_control(int id) const;
    Split split() const { return split_; }

    // The pieces the split rule cuts text into (for the tests).
    std::vector<std::string> pre_split(const std::string& text) const;

private:
    void encode_word(const std::string& word, std::vector<int>& out) const;

    std::vector<std::string> text_;
    std::vector<int> type_;
    std::unordered_map<std::string, int> ids_;
    std::unordered_map<std::string, int> ranks_;  // "left right" -> merge rank
    std::vector<int> specials_;                   // control and user-defined tokens, longest first
    std::vector<int> ends_;
    bool first_[256] = {};  // bytes a special token can start with
    int bos_ = -1;
    int eos_ = -1;
    bool add_bos_ = false;
    Split split_ = Split::Gpt2;
    mutable std::unordered_map<std::string, std::vector<int>> cache_;
};

}  // namespace tide
