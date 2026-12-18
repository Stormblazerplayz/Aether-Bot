// Aether's tools: what a model may do besides writing text, and which of them the user lets it use.
//
// Every model route (Tide, Ollama, the Claude API, the Claude plan) asks the same ToolBox which tools
// are on, describes them to the model in its own format, and runs each call through ToolBox::run.
// A tool that is off is never described to the model, and a call to it is refused here as well, so
// switching a tool off in Settings takes effect on the next call even in the middle of a reply.
//
// The switches and the work folder are kept in tools.json in the data folder. Risky tools (write
// files, run commands) start switched off. File tools only reach inside the work folder.
#pragma once

#include <filesystem>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "json.h"

namespace aether {

struct ToolSpec {
    std::string name;         // what the model calls, such as "web_search"
    std::string label;        // what Settings shows, such as "Web search"
    std::string about;        // one line for Settings
    std::string description;  // what the model is told
    Json schema;              // JSON Schema of the arguments (an object)
    bool risky = false;       // changes something on this PC; off until the user switches it on
};

// Every tool Aether has, in the order Settings shows them.
const std::vector<ToolSpec>& all_tools();
const ToolSpec* find_tool_spec(const std::string& name);

// The result of one call. ok false: text says what went wrong, in words the model can act on.
struct ToolResult {
    bool ok = false;
    std::string text;
    std::string image;       // base64 of a picture to hand back with the text (computer use), or empty
    std::string image_type;  // its media type, such as image/jpeg
};

class ToolBox {
public:
    static constexpr size_t kMaxResultChars = 12000;  // what one call can hand back to the model
    static constexpr int kMaxCallsPerReply = 12;

    explicit ToolBox(std::filesystem::path data_dir);

    // For Settings: {"tools":[{name,label,about,risky,on}], "workFolder": "...", "defaultWorkFolder": "..."}
    Json settings() const;
    // Applies {"on": {name: bool, ...}, "workFolder": "..."}; unknown names are refused.
    // Throws std::invalid_argument with a message the user can read.
    Json update(const Json& patch);

    bool enabled(const std::string& name) const;
    // The tools that are on. The computer tool is left out unless with_computer: only the Claude API route can use it,
    // and never a background step.
    std::vector<ToolSpec> enabled_tools(bool with_computer = false) const;
    std::filesystem::path work_folder() const;

    // Runs one call. Refused when the tool is off or the arguments are wrong.
    ToolResult run(const std::string& name, const Json& arguments);

    // A short line for the chat, such as: Searched the web for "weather in Oslo".
    static std::string note(const std::string& name, const Json& arguments);

    // Injected so tests need no network and no shell. Each returns text, or nothing with error set.
    using SearchFn = std::function<std::optional<std::string>(const std::string& query, std::string& error)>;
    using FetchFn = std::function<std::optional<std::string>(const std::string& url, std::string& error)>;
    using CommandFn = std::function<std::optional<std::string>(const std::string& command,
                                                               const std::filesystem::path& folder, int timeout_s,
                                                               std::string& error)>;
    void set_search(SearchFn fn) { search_ = std::move(fn); }
    void set_fetch(FetchFn fn) { fetch_ = std::move(fn); }
    void set_command(CommandFn fn) { command_ = std::move(fn); }
    // The threads tool: App answers it from the agent board.
    using AgentFn = std::function<ToolResult(const Json& arguments)>;
    void set_agent(AgentFn fn) { agent_ = std::move(fn); }
    // The notifications tool: App answers it from the notification feed (see notify.h).
    void set_notify(AgentFn fn) { notify_ = std::move(fn); }

    // Computer use: App wires these to ComputerUse. run_computer is for a call to a member of the computer toolset
    // (left_click, type, ...). begin_reply and end_reply bracket one reply, which is one task.
    using ComputerFn = std::function<ToolResult(const std::string& action, const Json& input)>;
    void set_computer(ComputerFn run, std::function<void()> begin, std::function<void()> end) {
        computer_ = std::move(run);
        computer_begin_ = std::move(begin);
        computer_end_ = std::move(end);
    }
    ToolResult run_computer(const std::string& action, const Json& input);
    void begin_reply() const { if (computer_begin_) computer_begin_(); }
    void end_reply() const { if (computer_end_) computer_end_(); }

    // Tests only: a clock for the time tool (seconds since 1970, and the minutes east of UTC).
    void set_clock(std::function<std::pair<long long, int>()> fn) { clock_ = std::move(fn); }

private:
    void load_locked() const;
    void save_locked() const;
    ToolResult run_notes(const Json& args);
    ToolResult run_todo(const Json& args);
    ToolResult run_list_files(const Json& args);
    ToolResult run_read_file(const Json& args);
    ToolResult run_write_file(const Json& args);
    ToolResult run_time() const;

    std::filesystem::path dir_;
    mutable std::mutex lock_;
    mutable bool loaded_ = false;
    mutable Json on_ = Json::object();  // name -> bool, only the ones the user changed
    mutable std::string folder_;        // empty: the default work folder
    std::mutex notes_lock_;
    SearchFn search_;
    FetchFn fetch_;
    CommandFn command_;
    AgentFn agent_;
    AgentFn notify_;
    ComputerFn computer_;
    std::function<void()> computer_begin_, computer_end_;
    std::function<std::pair<long long, int>()> clock_;
};

// Pure helpers, exposed for the tests.

// Evaluates an arithmetic expression: + - * / % ^, brackets, sqrt sin cos tan asin acos atan log
// (base 10) ln exp abs round floor ceil min max, pi and e. Nothing (and error set) if it is not one.
std::optional<double> calculate(const std::string& expression, std::string& error);
std::string format_number(double value);

// A path the model gave, inside folder. Absolute paths, "..", drive letters and anything that ends
// up outside folder are refused. The result is lexically normal; it need not exist.
std::optional<std::filesystem::path> path_inside(const std::filesystem::path& folder, const std::string& given,
                                                 std::string& error);

// Whether a URL may be fetched: http or https, with a host that is not this PC or a private network.
bool fetchable_url(const std::string& url, std::string& error);

// The readable text of an HTML page (scripts, styles and tags removed, entities decoded), with the
// title on the first line and links kept as "text (url)".
std::string page_text(const std::string& html);

// Text cut to max_chars code points, with a note saying how much was left out.
std::string clip_result(const std::string& text, size_t max_chars);

// The three forms the model routes want, built from the tools that are on.
Json anthropic_tools(const std::vector<ToolSpec>& tools);    // [{name, description, input_schema}]; computer is {type: computer_toolset_20260801}
Json openai_tools(const std::vector<ToolSpec>& tools);       // [{type:function, function:{...}}] (Ollama)
std::string tide_tool_json(const ToolSpec& tool);            // one tool, as Tide's chat template wants it

// The real network and shell calls (Windows; elsewhere they say they are not available).
std::optional<std::string> fetch_page(const std::string& url, std::string& error);
std::optional<std::string> run_shell_command(const std::string& command, const std::filesystem::path& folder,
                                             int timeout_s, std::string& error);

}  // namespace aether
