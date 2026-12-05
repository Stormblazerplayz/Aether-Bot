// Aether updates itself from the project's GitHub Releases.
//
// The page never talks to GitHub. This code asks GitHub for the newest release, downloads
// Aether.exe into the data folder, checks it against the release's SHA-256, starts it once to
// see that it runs, and keeps it until the next start (or "Restart to update"). Then it swaps
// it in for the running exe and starts the new one.
//
// Only https://api.github.com and GitHub's own download hosts are used. For tests,
// AETHER_UPDATE_BASE=http://127.0.0.1:port points the check at a stand-in on this PC, and then
// downloads are only allowed from that same address.
#pragma once

#include <atomic>
#include <condition_variable>
#include <filesystem>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <thread>

#include "json.h"

namespace aether {

// ---- pieces that need no network (unit tested)

struct Version {
    int major = 0;
    int minor = 0;
    int patch = 0;
};

// "1.2.3" or "v1.2.3". Anything else (1.2, 1.2.3.4, 1.2.3-beta, huge numbers) is refused.
std::optional<Version> parse_version(std::string_view text);
int compare_versions(const Version& a, const Version& b);  // -1, 0 or 1
std::string version_string(const Version& v);              // "1.2.3"

struct Url {
    bool secure = true;
    std::string host;  // lower case
    unsigned short port = 443;
    std::string target = "/";  // path and query
};

// http:// and https:// only; no user name, no fragment, plain host names.
std::optional<Url> parse_url(std::string_view text);

struct UpdateSource {
    std::string repo = "Stormblazerplayz/Aether-Bot";
    bool secure = true;  // false: a stand-in on this PC
    std::string host = "api.github.com";
    unsigned short port = 443;
};

// AETHER_UPDATE_BASE: only http://127.0.0.1:port or http://localhost:port.
std::optional<UpdateSource> parse_update_base(std::string_view url);

// May Aether download from this address? GitHub's own hosts over https, or (for the stand-in)
// only the stand-in itself. Checked for the first address and for every redirect.
bool download_allowed(const Url& url, const UpdateSource& source);

struct ReleaseInfo {
    std::string tag;  // as published, for example v1.2.3
    Version version;
    std::string notes;
    std::string page_url;  // the release page, only if it is on github.com
    std::string exe_url;
    long long exe_size = -1;
    std::string sha256_url;  // the Aether.exe.sha256 asset, if there is one
    std::string digest;      // GitHub's own sha256 of the exe, if it gave one
    std::string problem;     // why this release cannot be installed (yet); empty if it can
};

// Reads GitHub's "latest release" answer. Nothing comes back for a draft, a pre-release or a
// tag that is not a version; why_not says which. A release without Aether.exe or a checksum
// comes back with problem set.
std::optional<ReleaseInfo> parse_release(const Json& release, std::string& why_not);

// The first word of a .sha256 file ("<64 hex>  Aether.exe"). The file name, if given, must match.
std::optional<std::string> parse_checksum(std::string_view text, std::string_view file_name);

// Looks at the first bytes of a file: a 64-bit Windows program (not a DLL).
bool looks_like_x64_exe(std::string_view head);

// ---- the updater

struct UpdaterConfig {
    bool enabled = false;       // false: no network at all (tests, unless a stand-in is set)
    bool auto_start = false;    // check by itself soon after start and every few hours
    bool just_updated = false;  // this run was started by an update
    UpdateSource source;
};

class Updater {
public:
    Updater(UpdaterConfig config, const std::filesystem::path& data_dir);
    ~Updater();
    Updater(const Updater&) = delete;
    Updater& operator=(const Updater&) = delete;

    void start();  // starts the background thread, if updates are enabled
    void stop();   // asks it to finish; a download in progress is dropped when the process ends

    bool check_now();  // false if updates are off. Does nothing if a check is already running.
    Json status() const;
    void set_auto(bool on);

    // Puts the downloaded version in place of the running exe and starts it. Returns what went
    // wrong, or "" once the new version is running. The caller then closes this one.
    std::string install();

private:
    struct Staged {
        std::string version;
        std::string file;
        std::string sha256;
    };

    void load();
    void loop();
    void run_check();
    std::string download_and_stage(const ReleaseInfo& release);
    void begin(const char* activity);
    void finish(const std::string& latest, const std::string& message);
    void fail(const std::string& message);
    void save_settings() const;

    const UpdaterConfig cfg_;
    const std::filesystem::path dir_;
    const std::string current_;

    mutable std::mutex m_;
    std::condition_variable cv_;
    std::thread worker_;
    std::atomic<bool> cancel_{false};
    bool started_ = false;
    bool requested_ = false;
    bool poked_ = false;
    bool auto_ = true;
    std::string activity_;      // checking, downloading, installing; empty when idle
    std::string result_ = "idle";  // idle, ok, error, off
    std::string latest_;
    std::string notes_;
    std::string page_url_;
    std::string message_;
    std::string checked_at_;
    long long done_ = 0;
    long long total_ = 0;
    Staged staged_;
};

// At start-up: if an update was downloaded last time, put it in place and start it.
// Returns true when the new version was started (this process should then exit).
bool apply_pending_update(const std::filesystem::path& data_dir);

// After an update, the old exe sits next to the new one as Aether.exe.old. Removes it.
void remove_old_exes();

// Waits (up to timeout_ms) for a process to end. Does nothing if it is already gone.
void wait_for_process_exit(unsigned long pid, unsigned long timeout_ms);

}  // namespace aether
