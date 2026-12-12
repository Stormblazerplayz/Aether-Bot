// Tide: laying out a conversation the way the model was trained to read it.
//
// Each model family marks who is speaking with its own special tokens. These are written out
// here rather than interpreted from the Jinja template in the file: shipping a template engine
// for a dozen fixed lines would be a big dependency, and the tests pin the exact layout.
#pragma once

#include <string>
#include <vector>

namespace tide {

class Vocab;

struct ChatMessage {
    std::string role;     // system, user, assistant or tool
    std::string content;  // for a tool: what the tool returned
};

enum class ChatFormat { ChatML, Llama3, Spark };

// The format a model expects, from the special tokens it has. False if neither is there.
bool detect_format(const Vocab& v, ChatFormat& out);

struct ChatOptions {
    ChatFormat format = ChatFormat::ChatML;
    bool no_think = false;             // Qwen3: answer straight away, without a <think> section
    std::vector<std::string> tools;    // one JSON function description per tool (ChatML only)
};

std::string render_chat(const std::vector<ChatMessage>& messages, const ChatOptions& opts);

// The text inside the first complete <tool_call>...</tool_call>, if the reply has one.
bool find_tool_call(const std::string& reply, std::string& call, size_t* begin = nullptr);

}  // namespace tide
