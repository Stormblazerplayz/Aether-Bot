// A local record of finished chat replies, for training a model later.
//
// Each finished reply is one line in logs/conversations.jsonl inside the data folder. The file
// never leaves this PC: nothing here sends it anywhere. The user can switch the log off, clear it,
// or export it as a training file in the usual chat layout. Connector commands and API keys are not
// written here, and nothing else is written besides what was typed and what came back.
#pragma once

#include <filesystem>
#include <mutex>
#include <string>

#include "json.h"

namespace aether {

struct LogEntry {
    std::string ts;          // when the reply was finished (UTC)
    std::string chat_id;
    std::string model;       // the model id the reply came from
    std::string request;     // the user's last message
    std::string reply;       // the answer shown to the user
    std::string review;      // passed, retried, warned, unresolved, or empty for hosted models
    std::string stop_reason;
    int searches = 0;        // web searches run for this reply
};

class ConversationLog {
public:
    explicit ConversationLog(std::filesystem::path data_dir);

    bool enabled() const;
    void set_enabled(bool on);

    // Writes one line when logging is on and the reply is not empty. Returns true if it wrote.
    bool append(const LogEntry& entry);

    // {"enabled": bool, "entries": n, "bytes": n, "file": "logs/conversations.jsonl"}
    Json status() const;

    // Deletes every logged reply. Returns how many were removed.
    size_t clear();

    // Writes logs/training-<time>.jsonl, one {"messages":[user, assistant]} object per reply, and
    // returns its path and how many replies it holds. Replies with no user message are skipped.
    Json export_training();

private:
    size_t count_locked() const;

    std::filesystem::path dir_;
    std::filesystem::path file_;
    std::filesystem::path settings_;
    mutable std::mutex lock_;
};

}  // namespace aether
