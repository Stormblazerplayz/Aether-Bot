// Tests for the command runner and for cut_output. The runner is tested with real commands (cmd.exe and ping):
// the exit code, a timeout, Stop, a long output kept at both ends, a program that does not exist, and bad input.
#include <atomic>
#include <chrono>
#include <filesystem>
#include <string>
#include <thread>

#include "check.h"
#include "tests.h"
#include "tools.h"
#include "util.h"

using namespace aether;
namespace fs = std::filesystem;

static std::string repeat(const std::string& unit, size_t count) {
    std::string out;
    for (size_t i = 0; i < count; ++i) out += unit;
    return out;
}

void test_command() {
    // cut_output: text that fits comes back as it is
    CHECK(cut_output("", 10, 4) == "");
    CHECK(cut_output("hello", 10, 4) == "hello");
    CHECK(cut_output("hello", 5, 2) == "hello");

    // 100 characters cut to 60: 20 from the start, the note (74 left out), then 6 from the end
    const std::string letters = repeat("abcdefghij", 10);
    CHECK(cut_output(letters, 60, 20) == "abcdefghijabcdefghij\n... [74 characters left out] ...\nefghij");
    CHECK(cut_output(letters, 60, 20).size() == 60);
    // a head longer than the room left: the start is shortened to make room for the note, and there is no end
    CHECK(cut_output(letters, 40, 50) == "abcdef\n... [94 characters left out] ...\n");
    // too short for any note: the text is just cut
    CHECK(cut_output(letters, 5, 2) == "abcde");
    CHECK(cut_output(letters, 0, 0) == "");

    // characters, not bytes: each e-acute is two bytes and one character
    const std::string accents = repeat("\xC3\xA9", 100);
    const std::string accents_cut = cut_output(accents, 60, 20);
    CHECK(utf8_count(accents_cut) == 60);
    CHECK(accents_cut == repeat("\xC3\xA9", 20) + "\n... [74 characters left out] ...\n" + repeat("\xC3\xA9", 6));

    // run_command: a command that prints, and exits with 0
    const fs::path folder = fs::temp_directory_path();
    std::string output;
    CommandResult run = run_command(L"cmd.exe /c echo hello from aether", folder, 20000, nullptr, output);
    CHECK(run.started);
    CHECK(run.exit_code == 0);
    CHECK(!run.timed_out && !run.cancelled);
    CHECK(output == "hello from aether\n");

    // the exit code is the command's own
    run = run_command(L"cmd.exe /c exit 3", folder, 20000, nullptr, output);
    CHECK(run.started);
    CHECK(run.exit_code == 3);

    // a long output: the start and the end are kept, and the middle is left out with a note
    run = run_command(L"cmd.exe /c for /l %i in (1,1,12000) do @echo line %i", folder, 20000, nullptr, output);
    CHECK(run.started);
    CHECK(run.exit_code == 0);
    CHECK(output.compare(0, 7, "line 1\n") == 0);
    CHECK(output.find("line 12000\n") != std::string::npos);
    CHECK(output.find(" bytes left out] ...\n") != std::string::npos);
    CHECK(output.size() < 70 * 1024);

    // a timeout ends the command in about the time asked
    run = run_command(L"ping -n 10 127.0.0.1", folder, 300, nullptr, output);
    CHECK(run.started);
    CHECK(run.timed_out);
    CHECK(!run.cancelled);
    CHECK(run.elapsed_ms >= 300);
    CHECK(run.elapsed_ms < 5000);

    // a timeout also ends the children of the command, so the output closes and the run returns in time
    run = run_command(L"cmd.exe /c ping -n 30 127.0.0.1", folder, 300, nullptr, output);
    CHECK(run.started);
    CHECK(run.timed_out);
    CHECK(run.elapsed_ms < 5000);

    // a process the command starts and leaves running is ended when the command ends
    run = run_command(L"cmd.exe /c start /b ping -n 30 127.0.0.1", folder, 20000, nullptr, output);
    CHECK(run.started);
    CHECK(!run.timed_out);
    CHECK(run.exit_code == 0);
    CHECK(run.elapsed_ms < 5000);

    // Stop, set from another thread after 200 ms, ends the command
    std::atomic<bool> stop{false};
    std::thread setter([&stop] {
        std::this_thread::sleep_for(std::chrono::milliseconds(200));
        stop = true;
    });
    run = run_command(L"ping -n 10 127.0.0.1", folder, 30000, &stop, output);
    setter.join();
    CHECK(run.started);
    CHECK(run.cancelled);
    CHECK(!run.timed_out);
    CHECK(run.elapsed_ms < 5000);

    // a program that does not exist is not started, and the reason is given
    run = run_command(L"aether-no-such-program.exe", folder, 5000, nullptr, output);
    CHECK(!run.started);
    CHECK(!run.problem.empty());
    CHECK(output.empty());

    // bad input: no command, a folder that is not there, and Stop already set
    run = run_command(L"   ", folder, 5000, nullptr, output);
    CHECK(!run.started);
    CHECK(!run.problem.empty());
    run = run_command(L"cmd.exe /c echo never", folder / "aether-no-such-folder", 5000, nullptr, output);
    CHECK(!run.started);
    CHECK(!run.problem.empty());
    std::atomic<bool> already{true};
    run = run_command(L"cmd.exe /c echo never", folder, 5000, &already, output);
    CHECK(!run.started);
    CHECK(run.cancelled);
    CHECK(output.empty());
}
