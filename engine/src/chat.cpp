#include "chat.h"

#include "vocab.h"

namespace tide {

bool detect_format(const Vocab& v, ChatFormat& out) {
    if (v.find("<|im_start|>") >= 0 && v.find("<|im_end|>") >= 0) {
        out = ChatFormat::ChatML;
        return true;
    }
    if (v.find("<|start_header_id|>") >= 0 && v.find("<|eot_id|>") >= 0) {
        out = ChatFormat::Llama3;
        return true;
    }
    // Spark: each turn is <|role|>text<|end|>, and the reply starts after <|assistant|>.
    if (v.find("<|system|>") >= 0 && v.find("<|user|>") >= 0 && v.find("<|assistant|>") >= 0 &&
        v.find("<|end|>") >= 0) {
        out = ChatFormat::Spark;
        return true;
    }
    return false;
}

namespace {

// Qwen's tool instructions, word for word from its chat template.
std::string tools_text(const std::vector<std::string>& tools) {
    std::string s =
        "\n\n# Tools\n\nYou may call one or more functions to assist with the user query.\n\n"
        "You are provided with function signatures within <tools></tools> XML tags:\n<tools>";
    for (const std::string& t : tools) s += "\n" + t;
    s += "\n</tools>\n\nFor each function call, return a json object with function name and arguments within "
         "<tool_call></tool_call> XML tags:\n<tool_call>\n{\"name\": <function-name>, \"arguments\": "
         "<args-json-object>}\n</tool_call>";
    return s;
}

}  // namespace

std::string render_chat(const std::vector<ChatMessage>& messages, const ChatOptions& opts) {
    std::string out;
    if (opts.format == ChatFormat::Llama3) {
        out = "<|begin_of_text|>";
        for (const ChatMessage& m : messages) {
            std::string role = m.role == "tool" ? "ipython" : m.role;
            out += "<|start_header_id|>" + role + "<|end_header_id|>\n\n" + m.content + "<|eot_id|>";
        }
        out += "<|start_header_id|>assistant<|end_header_id|>\n\n";
        return out;
    }
    if (opts.format == ChatFormat::Spark) {
        // Spark has no tool format yet: tools are not sent to it.
        for (const ChatMessage& m : messages) {
            std::string role = m.role == "tool" ? "user" : m.role;
            out += "<|" + role + "|>" + m.content + "<|end|>";
        }
        out += "<|assistant|>";
        return out;
    }
    size_t first = 0;
    if (!opts.tools.empty()) {
        std::string sys = !messages.empty() && messages[0].role == "system" ? messages[0].content : std::string();
        if (!messages.empty() && messages[0].role == "system") first = 1;
        out += "<|im_start|>system\n" + sys + tools_text(opts.tools) + "<|im_end|>\n";
    }
    for (size_t i = first; i < messages.size(); i++) {
        const ChatMessage& m = messages[i];
        if (m.role == "tool") {
            // Tool results that follow one another share one user turn.
            bool open = i == 0 || messages[i - 1].role != "tool";
            bool close = i + 1 == messages.size() || messages[i + 1].role != "tool";
            if (open) out += "<|im_start|>user";
            out += "\n<tool_response>\n" + m.content + "\n</tool_response>";
            if (close) out += "<|im_end|>\n";
            continue;
        }
        out += "<|im_start|>" + m.role + "\n" + m.content + "<|im_end|>\n";
    }
    out += "<|im_start|>assistant\n";
    if (opts.no_think) out += "<think>\n\n</think>\n\n";
    return out;
}

bool find_tool_call(const std::string& reply, std::string& call, size_t* begin) {
    size_t a = reply.find("<tool_call>");
    if (a == std::string::npos) return false;
    size_t b = reply.find("</tool_call>", a);
    if (b == std::string::npos) return false;
    call = reply.substr(a + 11, b - a - 11);
    size_t s = call.find_first_not_of(" \t\r\n"), e = call.find_last_not_of(" \t\r\n");
    call = s == std::string::npos ? std::string() : call.substr(s, e - s + 1);
    if (begin) *begin = a;
    return true;
}

}  // namespace tide
