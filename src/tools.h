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

#include <chrono>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "json.h"
#include "soundlib.h"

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
};

// Tools that come and go while the app runs (the tools of connected MCP servers). Their names start with "mcp__".
class ExtraTools {
public:
    virtual ~ExtraTools() = default;
    virtual std::vector<ToolSpec> list() = 0;                                        // the ones ready now
    virtual ToolResult call(const std::string& name, const Json& arguments) = 0;    // may ask the person first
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
    std::vector<ToolSpec> enabled_tools() const;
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
    // Opens an address in another program (the zoom_join tool). Injected so tests open nothing.
    using OpenFn = std::function<bool(const std::string& url, std::string& error)>;
    // Stores a file so the chat can show it. picture: a PNG/JPEG/GIF/WEBP (kept as an upload the person can pin
    // comments on); otherwise a sound, video or document. Returns the address the page fetches it from, such as
    // /api/uploads/<id> or /api/media/<id>.<ext> (or nothing, with error set).
    using SendFileFn = std::function<std::optional<std::string>(const std::string& bytes, const std::string& ext, bool picture, std::string& error)>;
    void set_send_file(SendFileFn fn) { send_file_ = std::move(fn); }
    void set_open(OpenFn fn) { open_ = std::move(fn); }
    void set_agent(AgentFn fn) { agent_ = std::move(fn); }
    // The corrections tool: App answers it from the corrections file (corrections_store.h).
    using CorrectionsFn = std::function<ToolResult(const Json& arguments)>;
    void set_corrections(CorrectionsFn fn) { corrections_ = std::move(fn); }
    // The sound library the sound tools use (and every sound sent with send_file is added to).
    void set_sounds(std::shared_ptr<SoundLibrary> sounds) { sounds_ = std::move(sounds); }
    void set_extra(std::shared_ptr<ExtraTools> extra) { extra_ = std::move(extra); }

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
    ToolResult run_whats_new(const Json& args) const;
    ToolResult run_notify(const Json& args);
    std::chrono::steady_clock::time_point last_notify_{};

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
    CorrectionsFn corrections_;
    OpenFn open_;
    SendFileFn send_file_;
    ToolResult run_send_file(const Json& args);
    ToolResult run_sound_search(const Json& args);
    ToolResult run_sound_send(const Json& args);
    ToolResult run_sound_save(const Json& args);
    std::shared_ptr<SoundLibrary> sounds_;
    std::shared_ptr<ExtraTools> extra_;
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
Json anthropic_tools(const std::vector<ToolSpec>& tools);    // [{name, description, input_schema}]
Json openai_tools(const std::vector<ToolSpec>& tools);       // [{type:function, function:{...}}] (Ollama)
std::string tide_tool_json(const ToolSpec& tool);            // one tool, as Tide's chat template wants it

// A Zoom invitation link (https://<name>.zoom.us/j/<id>?pwd=...) as the address that makes the Zoom app on this PC
// join that meeting: zoommtg://<host>/join?action=join&confno=<id>&pwd=<pwd>. Nothing (and error set) for any
// other address, so only Zoom meetings can be opened this way.
std::optional<std::string> zoom_join_url(const std::string& link, std::string& error);

// What a file extension is for the chat: how it is shown and what type it is served as.
struct MediaInfo {
    std::string kind;  // "picture", "audio", "video" or "file"
    std::string type;  // the content type
};
// Nothing for an extension that must never be sent (programs and scripts that Windows would run).
std::optional<MediaInfo> media_info(const std::string& extension);

// Opens an address with the program Windows has for it (the zoommtg:// scheme: the Zoom app). Windows only.
bool open_external_url(const std::string& url, std::string& error);

// The real network and shell calls (Windows; elsewhere they say they are not available).
std::optional<std::string> fetch_page(const std::string& url, std::string& error);
std::optional<std::string> run_shell_command(const std::string& command, const std::filesystem::path& folder,
                                             int timeout_s, std::string& error);

}  // namespace aether
