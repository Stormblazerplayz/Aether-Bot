// Runs the command behind a bot's test tool and collects what it prints. The command gets no window and no
// input, and it runs in a job object, so a timeout or Stop ends everything it started too. cut_output shortens
// long text for a bot: the start, a note of what was left out, and the end.
#include "tools.h"

#include <windows.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <string>
#include <system_error>
#include <vector>

#include "util.h"

namespace aether {

namespace {

constexpr DWORD kPollMs = 25;                  // how often a run checks for Stop and for the time
constexpr DWORD kEndWaitMs = 5000;             // how long a process that was just ended may take to go
constexpr DWORD kReaderWaitMs = 1000;          // how long the reader may take before a blocked read is cancelled
constexpr size_t kKeepHeadBytes = 16 * 1024;   // the start of the output that is kept
constexpr size_t kKeepTailBytes = 48 * 1024;   // the end of the output that is kept
constexpr size_t kCutFrameChars = 32;          // the note's text, not counting the digits of its count
constexpr size_t kMaxCountDigits = 20;

// A Windows handle, closed when it goes out of scope or by reset().
struct Handle {
    HANDLE h = nullptr;
    Handle() = default;
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    ~Handle() { reset(); }
    void reset() {
        if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h);
        h = nullptr;
    }
};

// Deletes a process attribute list when it goes out of scope. The memory behind it belongs to the caller.
struct AttributeList {
    LPPROC_THREAD_ATTRIBUTE_LIST list;
    ~AttributeList() { DeleteProcThreadAttributeList(list); }
};

// ---- cutting text

// A cut can fall inside a character. These drop the bytes of a character that the cut split, so the text starts
// and ends on whole characters.
void drop_partial_end(std::string& head) {
    for (size_t back = 1; back <= 4 && back <= head.size(); ++back) {
        const unsigned char c = static_cast<unsigned char>(head[head.size() - back]);
        if ((c & 0xC0) == 0x80) continue;  // a continuation byte: its lead byte comes before it
        const size_t length = c >= 0xF0 ? 4 : c >= 0xE0 ? 3 : c >= 0xC0 ? 2 : 1;
        if (back < length) head.resize(head.size() - back);
        return;
    }
}

void drop_partial_start(std::string& tail) {
    size_t skip = 0;
    while (skip < 3 && skip < tail.size() && (static_cast<unsigned char>(tail[skip]) & 0xC0) == 0x80) ++skip;
    tail.erase(0, skip);
}

size_t digit_count(size_t n) {
    size_t digits = 1;
    for (; n >= 10; n /= 10) ++digits;
    return digits;
}

// The byte offset just after the first chars characters. Characters are counted as utf8_count counts them: every byte
// that is not a continuation byte starts one. So the offset never falls inside a character.
size_t byte_after(const std::string& text, size_t chars) {
    size_t seen = 0;
    size_t i = 0;
    for (; i < text.size(); ++i) {
        const unsigned char c = static_cast<unsigned char>(text[i]);
        if ((c & 0xC0) == 0x80) continue;
        if (seen == chars) break;
        ++seen;
    }
    return i;
}

// ---- keeping the output

// Keeps the start and the end of what a command prints, and counts the bytes in between. Memory stays bounded however
// long the command runs, and the end survives: that is where a failure usually is.
class OutputKeeper {
public:
    OutputKeeper() : ring_(kKeepTailBytes) {}

    void add(const char* data, size_t size) {
        seen_ += size;
        if (head_.size() < kKeepHeadBytes) {
            const size_t take = std::min(size, kKeepHeadBytes - head_.size());
            head_.append(data, take);
            data += take;
            size -= take;
        }
        if (size >= kKeepTailBytes) {
            std::memcpy(ring_.data(), data + size - kKeepTailBytes, kKeepTailBytes);
            next_ = 0;
            filled_ = kKeepTailBytes;
        } else if (size > 0) {
            const size_t first = std::min(size, kKeepTailBytes - next_);
            std::memcpy(ring_.data() + next_, data, first);
            std::memcpy(ring_.data(), data + first, size - first);  // what does not fit wraps round to the start
            next_ = (next_ + size) % kKeepTailBytes;
            filled_ = std::min(kKeepTailBytes, filled_ + size);
        }
    }

    // The kept output in order. Where the middle was left out, a note says how many bytes.
    std::string text() const {
        std::string head = head_;
        std::string tail = tail_text();
        if (seen_ <= head.size() + tail.size()) return head + tail;  // nothing was left out
        drop_partial_end(head);
        drop_partial_start(tail);
        const size_t left = seen_ - head.size() - tail.size();
        return head + "\n... [" + std::to_string(left) + " bytes left out] ...\n" + tail;
    }

private:
    std::string tail_text() const {
        if (filled_ < kKeepTailBytes) return std::string(ring_.data(), filled_);
        return std::string(ring_.data() + next_, kKeepTailBytes - next_) + std::string(ring_.data(), next_);
    }

    std::string head_;
    std::vector<char> ring_;  // the newest bytes after the head; once it is full, the oldest is at next_
    size_t next_ = 0;         // where the next byte goes
    size_t filled_ = 0;       // bytes in the ring, at most kKeepTailBytes
    size_t seen_ = 0;         // every byte the command printed
};

// What the reader thread works on: the pipe, and what it has kept from it.
struct PipeReader {
    HANDLE pipe = nullptr;
    OutputKeeper keeper;
};

// Reads the output until no process holds the pipe's write end any more.
DWORD WINAPI read_pipe(LPVOID param) {
    PipeReader& reader = *static_cast<PipeReader*>(param);
    char buffer[16 * 1024];
    DWORD got = 0;
    while (ReadFile(reader.pipe, buffer, static_cast<DWORD>(sizeof buffer), &got, nullptr) && got > 0) {
        reader.keeper.add(buffer, got);
    }
    return 0;
}

// ---- running a command

// Ends the command and everything in its job, then waits briefly for the command to be gone.
void end_tree(HANDLE job, HANDLE process) {
    TerminateJobObject(job, 1);
    TerminateProcess(process, 1);  // the command itself, in case it never joined the job
    WaitForSingleObject(process, kEndWaitMs);
}

// The reader ends once no process holds the pipe. The job has ended by now, so that comes at once. If something still
// holds the pipe, the blocked read is cancelled rather than waited on for ever.
void wait_for_reader(HANDLE reader) {
    while (WaitForSingleObject(reader, kReaderWaitMs) == WAIT_TIMEOUT) CancelSynchronousIo(reader);
}

// A failed Windows call, worded for a person. The error number is there for support.
std::string windows_problem(const char* what, DWORD error) {
    return std::string(what) + " (Windows error " + std::to_string(error) + ").";
}

// ---- turning the output into text

// The output as UTF-8. Output that already is UTF-8 is kept as it is. Anything else is in the system's OEM code page,
// which is what console programs write unless they say otherwise.
std::string as_utf8(const std::string& raw) {
    if (utf8_valid(raw)) return raw;
    const int size = static_cast<int>(raw.size());
    const int wide_size = MultiByteToWideChar(CP_OEMCP, 0, raw.data(), size, nullptr, 0);
    if (wide_size <= 0) return {};
    std::wstring wide(static_cast<size_t>(wide_size), L'\0');
    MultiByteToWideChar(CP_OEMCP, 0, raw.data(), size, wide.data(), wide_size);
    return narrow(wide);
}

// Plain text for a person or a bot: line ends become LF, and terminal sequences (colours, cursor moves, window titles,
// links) and other control characters are dropped. Tabs stay.
std::string plain_text(const std::string& text) {
    const size_t n = text.size();
    const auto at = [&text](size_t k) { return static_cast<unsigned char>(text[k]); };
    std::string out;
    out.reserve(n);
    size_t i = 0;
    while (i < n) {
        const unsigned char c = at(i);
        if (c == 0x1B) {  // ESC starts a sequence
            ++i;
            if (i < n && at(i) == '[') {  // CSI: parameter and intermediate bytes, then one final byte
                ++i;
                while (i < n && at(i) >= 0x20 && at(i) <= 0x3F) ++i;
                if (i < n && at(i) >= 0x40 && at(i) <= 0x7E) ++i;
            } else if (i < n && at(i) == ']') {  // OSC, such as a window title or a link: it ends at BEL or ESC \ .
                ++i;
                while (i < n && at(i) != 0x07 && !(at(i) == 0x1B && i + 1 < n && at(i + 1) == '\\')) ++i;
                if (i < n) i += (at(i) == 0x07 ? 1 : 2);
            } else if (i < n && at(i) < 0x80) {  // a two-character sequence, such as ESC ( B
                ++i;
            }
        } else if (c == '\r') {  // CR LF and a lone CR both end the line
            out += '\n';
            i += (i + 1 < n && at(i + 1) == '\n') ? 2 : 1;
        } else {
            if (c == '\n' || c == '\t' || (c >= 0x20 && c != 0x7F)) out += static_cast<char>(c);
            ++i;
        }
    }
    return out;
}

}  // namespace

CommandResult run_command(const std::wstring& command_line, const std::filesystem::path& cwd, int64_t timeout_ms,
                          const std::atomic<bool>* cancel, std::string& output) {
    CommandResult result;
    output.clear();
    const auto begun = std::chrono::steady_clock::now();
    const auto elapsed = [begun] {
        return static_cast<int64_t>(
            std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - begun).count());
    };

    if (command_line.find_first_not_of(L" \t") == std::wstring::npos) {
        result.problem = "There is no command to run.";
        return result;
    }
    if (command_line.find(L'\0') != std::wstring::npos) {
        result.problem = "The command has a character that Windows cannot use.";
        return result;
    }
    std::error_code ec;
    if (!cwd.empty() && !std::filesystem::is_directory(cwd, ec)) {
        result.problem = "The folder " + narrow(cwd.wstring()) + " does not exist.";
        return result;
    }
    if (cancel && cancel->load()) {
        result.cancelled = true;
        result.problem = "Stopped before it started.";
        return result;
    }

    // The output pipe: the command writes to write_end, and this function reads read_end. Only the handles
    // listed in the attribute list below are inherited, so nothing else this program has open can keep the
    // pipe from closing.
    SECURITY_ATTRIBUTES inherit{};
    inherit.nLength = sizeof inherit;
    inherit.bInheritHandle = TRUE;
    Handle read_end;
    Handle write_end;
    if (!CreatePipe(&read_end.h, &write_end.h, &inherit, 0) ||
        !SetHandleInformation(read_end.h, HANDLE_FLAG_INHERIT, 0)) {
        result.problem = windows_problem("The command's output pipe could not be made", GetLastError());
        return result;
    }
    // Input comes from NUL, so a command that asks for input gets none.
    Handle input;
    input.h = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherit, OPEN_EXISTING,
                          0, nullptr);
    if (input.h == INVALID_HANDLE_VALUE) {
        result.problem = windows_problem("The command's input could not be opened", GetLastError());
        return result;
    }
    // The job holds the command and everything it starts. Ending the job, or closing it, ends them all.
    Handle job;
    job.h = CreateJobObjectW(nullptr, nullptr);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!job.h || !SetInformationJobObject(job.h, JobObjectExtendedLimitInformation, &limits, sizeof limits)) {
        result.problem = windows_problem("The command's job could not be made", GetLastError());
        return result;
    }
    // The command may inherit the two pipe ends and nothing else.
    SIZE_T attribute_bytes = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &attribute_bytes);  // fails by design: it reports the size needed
    std::vector<unsigned char> attribute_memory(attribute_bytes);
    const auto attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attribute_memory.data());
    if (!InitializeProcThreadAttributeList(attributes, 1, 0, &attribute_bytes)) {
        result.problem = windows_problem("The command could not be set up", GetLastError());
        return result;
    }
    const AttributeList attribute_guard{attributes};
    HANDLE inheritable[] = {input.h, write_end.h};
    if (!UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inheritable, sizeof inheritable,
                                   nullptr, nullptr)) {
        result.problem = windows_problem("The command could not be set up", GetLastError());
        return result;
    }

    STARTUPINFOEXW startup{};
    startup.StartupInfo.cb = sizeof startup;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = input.h;
    startup.StartupInfo.hStdOutput = write_end.h;
    startup.StartupInfo.hStdError = write_end.h;
    startup.lpAttributeList = attributes;
    std::wstring command = command_line;  // CreateProcessW may write into the buffer it is given
    const std::wstring folder = cwd.wstring();
    PROCESS_INFORMATION info{};
    if (!CreateProcessW(nullptr, command.data(), nullptr, nullptr, TRUE,
                        CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT, nullptr,
                        folder.empty() ? nullptr : folder.c_str(), &startup.StartupInfo, &info)) {
        const DWORD error = GetLastError();
        result.problem = error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND
                             ? "Windows could not find that program."
                             : windows_problem("The command could not be started", error);
        return result;
    }
    Handle process;
    process.h = info.hProcess;
    Handle primary_thread;
    primary_thread.h = info.hThread;
    // The command has its own copies of the write end and of NUL now. Ours must close, or the output would never end.
    write_end.reset();
    input.reset();

    // The command is still suspended, so it can join the job before it runs anything.
    if (!AssignProcessToJobObject(job.h, process.h)) {
        const DWORD error = GetLastError();
        end_tree(job.h, process.h);
        result.problem = windows_problem("The command could not be set up", error);
        return result;
    }
    if (ResumeThread(primary_thread.h) == static_cast<DWORD>(-1)) {
        const DWORD error = GetLastError();
        end_tree(job.h, process.h);
        result.problem = windows_problem("The command could not be started", error);
        return result;
    }
    // The output is read on a thread of its own, so the command never waits on this one to look.
    PipeReader pipe_reader;
    pipe_reader.pipe = read_end.h;
    Handle reader;
    reader.h = CreateThread(nullptr, 0, read_pipe, &pipe_reader, 0, nullptr);
    if (!reader.h) {
        const DWORD error = GetLastError();
        end_tree(job.h, process.h);
        result.problem = windows_problem("The command's output could not be read", error);
        return result;
    }
    result.started = true;

    // Wait for the command to end, for the time to run out, or for Stop. Wakes early when the command ends.
    for (;;) {
        if (WaitForSingleObject(process.h, 0) == WAIT_OBJECT_0) break;
        if (cancel && cancel->load()) {
            result.cancelled = true;
            break;
        }
        const int64_t waited = elapsed();
        if (waited >= timeout_ms) {
            result.timed_out = true;
            break;
        }
        WaitForSingleObject(process.h, static_cast<DWORD>(std::min<int64_t>(kPollMs, timeout_ms - waited)));
    }
    // Whatever the command left running ends too, so nothing outlives the run. Then the pipe closes, and the
    // reader ends.
    end_tree(job.h, process.h);
    DWORD code = 0;
    if (GetExitCodeProcess(process.h, &code)) result.exit_code = code;
    wait_for_reader(reader.h);
    result.elapsed_ms = elapsed();
    output = plain_text(as_utf8(pipe_reader.keeper.text()));
    return result;
}

std::string cut_output(const std::string& text, size_t limit, size_t head) {
    const size_t total = utf8_count(text);
    if (total <= limit) return text;
    // The note is kCutFrameChars characters plus the digits of the count it gives, and that count depends on
    // how much is cut. The first digit count that describes its own note is used, so the result is exactly
    // limit characters long.
    for (size_t digits = 1; digits <= kMaxCountDigits; ++digits) {
        if (limit < kCutFrameChars + digits) break;  // no room for the note: the text is cut plainly below
        const size_t left = total - limit + kCutFrameChars + digits;
        if (digit_count(left) != digits) continue;
        const size_t room = limit - kCutFrameChars - digits;  // characters for the start and the end together
        const size_t head_chars = std::min(head, room);
        const size_t tail_chars = room - head_chars;
        return text.substr(0, byte_after(text, head_chars)) + "\n... [" + std::to_string(left) +
               " characters left out] ...\n" + text.substr(byte_after(text, total - tail_chars));
    }
    return text.substr(0, byte_after(text, limit));
}

}  // namespace aether
