#include "claude_cli.h"

#include <windows.h>

#include <algorithm>
#include <chrono>
#include <filesystem>
#include <string_view>
#include <thread>
#include <vector>

#include "claude_plan.h"
#include "config.h"
#include "local_models.h"
#include "util.h"

namespace aether {

namespace {

namespace fs = std::filesystem;

// Owns one HANDLE and closes it once.
struct Handle {
    HANDLE h = nullptr;
    Handle() = default;
    explicit Handle(HANDLE v) : h(v) {}
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    ~Handle() { reset(); }
    void reset(HANDLE v = nullptr) {
        if (h) CloseHandle(h);
        h = v;
    }
};

bool is_file(const fs::path& p) {
    std::error_code ec;
    return fs::is_regular_file(p, ec);
}

// The first file of this name on the PATH, if any.
std::optional<fs::path> on_path(const wchar_t* name) {
    wchar_t buf[2 * MAX_PATH];
    DWORD n = SearchPathW(nullptr, name, nullptr, 2 * MAX_PATH, buf, nullptr);
    if (n == 0 || n >= 2 * MAX_PATH) return std::nullopt;
    return fs::path(std::wstring(buf, n));
}

// Writes all of data to a pipe. False if the other end went away.
bool write_all(HANDLE h, const std::string& data) {
    size_t done = 0;
    while (done < data.size()) {
        DWORD chunk = static_cast<DWORD>(std::min<size_t>(data.size() - done, 65536));
        DWORD wrote = 0;
        if (!WriteFile(h, data.data() + done, chunk, &wrote, nullptr) || wrote == 0) return false;
        done += wrote;
    }
    return true;
}

// Fails with a short reason when a pipe or process cannot be made.
UpstreamError start_failure() {
    return {"local", "Claude Code could not be started on this PC. Check that it still runs in a terminal."};
}

}  // namespace

std::optional<ClaudeCli> find_claude_cli() {
    // The native installer puts claude.exe in %USERPROFILE%\.local\bin; npm puts claude.cmd in
    // %APPDATA%\npm. The PATH is checked too, after those.
    const std::string home = env_var(L"USERPROFILE");
    const std::string appdata = env_var(L"APPDATA");
    std::vector<fs::path> exes;
    if (!home.empty()) exes.push_back(fs::u8path(home) / ".local" / "bin" / "claude.exe");
    if (auto p = on_path(L"claude.exe")) exes.push_back(*p);
    for (const fs::path& p : exes) {
        if (is_file(p)) return ClaudeCli{p, false};
    }
    std::vector<fs::path> cmds;
    if (!appdata.empty()) cmds.push_back(fs::u8path(appdata) / "npm" / "claude.cmd");
    if (auto p = on_path(L"claude.cmd")) cmds.push_back(*p);
    for (const fs::path& p : cmds) {
        if (is_file(p)) return ClaudeCli{p, true};
    }
    return std::nullopt;
}

std::optional<UpstreamError> claude_plan_stream(const std::string& model_id, const Json& request,
                                                const fs::path& work_dir,
                                                const std::function<bool(const std::string&)>& on_text,
                                                const std::function<bool()>& cancelled, Usage& usage,
                                                const std::vector<std::string>& tools, const fs::path& tool_dir,
                                                const PlanMcp* mcp) {
    const std::string model(std::string_view(model_id).substr(std::string_view(config::kPlanPrefix).size()));

    std::optional<ClaudeCli> cli = find_claude_cli();
    if (!cli) {
        return UpstreamError{"local",
                             "Claude Code is not on this PC. Install it from claude.com/claude-code, then try again."};
    }

    claude_plan::Prompt prompt;
    std::string error;
    if (!claude_plan::build_prompt(request, prompt, error)) return UpstreamError{"bad_request", error};

    // The system text goes in a file, and the conversation on stdin, so no user text is ever on
    // the command line.
    const fs::path system_file = work_dir / "system-prompt.txt";
    try {
        std::error_code ec;
        fs::create_directories(work_dir, ec);
        write_file_atomic(system_file, prompt.system.empty() ? std::string("You are a helpful assistant.") : prompt.system);
    } catch (const std::exception&) {
        return UpstreamError{"local", "Aether could not write its folder on this PC."};
    }

    // Pipes: stdin for the conversation, stdout for the stream. stderr goes to NUL so a program
    // that writes a lot there can never block.
    SECURITY_ATTRIBUTES sa{sizeof sa, nullptr, TRUE};
    Handle in_read, in_write, out_read, out_write, nul;
    HANDLE a = nullptr, b = nullptr;
    if (!CreatePipe(&a, &b, &sa, 0)) return start_failure();
    in_read.reset(a);
    in_write.reset(b);
    if (!CreatePipe(&a, &b, &sa, 0)) return start_failure();
    out_read.reset(a);
    out_write.reset(b);
    // The parent's ends must not be inherited, or the child never sees the pipe close.
    if (!SetHandleInformation(in_write.h, HANDLE_FLAG_INHERIT, 0)) return start_failure();
    if (!SetHandleInformation(out_read.h, HANDLE_FLAG_INHERIT, 0)) return start_failure();
    HANDLE n = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, nullptr);
    if (n == INVALID_HANDLE_VALUE) return start_failure();
    nul.reset(n);

    std::vector<std::wstring> args;
    // With file or command tools, Claude Code works in the work folder, as Aether's own tools do.
    const bool in_folder = !tools.empty() && !tool_dir.empty();
    if (in_folder) {
        std::error_code ec;
        fs::create_directories(tool_dir, ec);
    }
    const fs::path run_dir = in_folder ? tool_dir : work_dir;
    // Pictures: Claude Code reads files, so each is saved under the folder it runs in and the transcript names it.
    std::vector<std::string> use_tools = tools;
    if (!prompt.images.empty()) {
        std::vector<std::string> paths;
        try {
            const fs::path dir = run_dir / "aether-images";
            std::error_code ec;
            fs::create_directories(dir, ec);
            // Pictures from earlier messages are cleared after an hour; nothing here is kept for long.
            for (const auto& entry : fs::directory_iterator(dir, ec)) {
                std::error_code ec2;
                if (entry.is_regular_file(ec2) &&
                    fs::file_time_type::clock::now() - entry.last_write_time(ec2) > std::chrono::hours(1)) {
                    fs::remove(entry.path(), ec2);
                }
            }
            for (const claude_plan::PromptImage& img : prompt.images) {
                std::string bytes;
                if (!base64_decode(img.data, bytes) || bytes.empty()) { paths.push_back(std::string()); continue; }
                const fs::path file = dir / ("picture-" + new_id() + "." + claude_plan::image_extension(img.media_type));
                write_file_atomic(file, bytes);
                paths.push_back(narrow(file.wstring()));
            }
        } catch (const std::exception&) {
            return UpstreamError{"local", "Aether could not save the picture for Claude Code."};
        }
        claude_plan::attach_images(prompt, paths);
        if (std::find(use_tools.begin(), use_tools.end(), "Read") == use_tools.end()) use_tools.push_back("Read");
    }
    // Aether's own tools (threads, notify, notes, ...): a small config file names its local MCP server.
    std::string mcp_file;
    std::vector<std::string> mcp_names;
    if (mcp && !mcp->url.empty() && !mcp->tools.empty()) {
        try {
            const fs::path file = work_dir / "aether-mcp.json";
            write_file_atomic(file, claude_plan::mcp_config_json(mcp->url, mcp->token));
            mcp_file = narrow(file.wstring());
            mcp_names = claude_plan::mcp_tool_names(mcp->tools);
        } catch (const std::exception&) {
            mcp_file.clear();  // the reply still works, without Aether's own tools
        }
    }
    for (const std::string& arg : claude_plan::arguments(model, narrow(system_file.wstring()), use_tools,
                                                         in_folder ? narrow(tool_dir.wstring()) : std::string(),
                                                         mcp_file, mcp_names)) {
        args.push_back(widen(arg));
    }
    std::wstring line = claude_plan::command_line(cli->path.wstring(), args, cli->is_cmd);
    std::vector<wchar_t> mutable_line(line.begin(), line.end());
    mutable_line.push_back(L'\0');

    STARTUPINFOW si{};
    si.cb = sizeof si;
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = in_read.h;
    si.hStdOutput = out_write.h;
    si.hStdError = nul.h;
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(nullptr, mutable_line.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr,
                        run_dir.c_str(), &si, &pi)) {
        return start_failure();
    }
    Handle process(pi.hProcess);
    Handle thread(pi.hThread);
    // Close the child's ends here, so the stream ends when the child exits.
    in_read.reset();
    out_write.reset();
    nul.reset();

    // The conversation is written by a thread of its own: the child may print its start-up lines
    // before it reads stdin, and a full stdout pipe must never block this write. The thread owns
    // the write end and closes it, which is what ends the child's stdin. Joined on every exit.
    HANDLE writer_end = in_write.h;
    in_write.h = nullptr;
    std::thread writer([writer_end, &prompt] {
        write_all(writer_end, prompt.transcript);
        CloseHandle(writer_end);
    });
    struct Joiner {
        std::thread& t;
        ~Joiner() {
            if (t.joinable()) t.join();
        }
    } joiner{writer};

    std::string pending, raw;  // raw keeps the lines that are not JSON, for an error message
    std::optional<UpstreamError> failure;
    bool stopped = false, got_result = false;
    char buf[16384];
    for (;;) {
        if (cancelled()) {
            TerminateProcess(process.h, 1);
            usage.stop_reason = "stopped";
            return std::nullopt;
        }
        DWORD got = 0;
        if (!ReadFile(out_read.h, buf, sizeof buf, &got, nullptr) || got == 0) break;  // the child is done
        split_lines(pending, std::string_view(buf, got), [&](const std::string& text) {
            if (stopped || failure) return;
            const std::string note = claude_plan::tool_note(text);
            if (!note.empty()) {
                ++usage.tool_uses;  // a tool ran, so this reply is work and gets its ETA line (eta.h)
                if (!on_text("\n\n_" + note + "._\n\n")) stopped = true;
                return;
            }
            claude_plan::Piece piece;
            if (!claude_plan::parse_line(text, piece)) {
                if (raw.size() < 4096) raw += text + "\n";
                return;
            }
            if (piece.is_result) {
                got_result = true;
                if (piece.is_error) {
                    failure = claude_plan::error_for_result(piece.result);
                    return;
                }
                usage.stop_reason = piece.stop_reason == "max_tokens" ? "max_tokens" : "end_turn";
                usage.input_tokens = piece.input_tokens;
                usage.output_tokens = piece.output_tokens;
                return;
            }
            if (!piece.text.empty() && !on_text(piece.text)) stopped = true;
        });
        if (stopped) {
            TerminateProcess(process.h, 1);
            usage.stop_reason = "stopped";
            return std::nullopt;
        }
        if (failure) break;
    }

    if (WaitForSingleObject(process.h, 5000) == WAIT_TIMEOUT) TerminateProcess(process.h, 1);
    if (failure) return failure;
    if (cancelled()) {
        usage.stop_reason = "stopped";
        return std::nullopt;
    }
    if (!got_result) {
        if (!raw.empty()) return claude_plan::error_for_result(raw);
        DWORD code = 0;
        GetExitCodeProcess(process.h, &code);
        return UpstreamError{"other", "Claude Code stopped before the reply was finished (exit code " +
                                          std::to_string(code) + ")."};
    }
    return std::nullopt;
}

}  // namespace aether
