// Tests the default permissions: connector tools decided by the server's hints, thread actions decided by name, the
// stricter setting that asks for everything, and the shell commands that install software or change a security setting.
#include <cstdio>
#include <string>

#include "permissions.h"

using namespace aether::permissions;

static int g_checks = 0;
static int g_failed = 0;

#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

int main() {
    // Connector tools with the stricter setting off: read-only and not-destructive run; destructive or unknown asks.
    CHECK(connector_default(true, Hint::unknown, false) == "allow");
    CHECK(connector_default(true, Hint::not_destructive, false) == "allow");
    CHECK(connector_default(false, Hint::not_destructive, false) == "allow");
    CHECK(connector_default(false, Hint::destructive, false) == "ask");
    CHECK(connector_default(false, Hint::unknown, false) == "ask");
    CHECK(connector_default(true, Hint::destructive, false) == "allow");  // read-only means no change, whatever the hint

    // The stricter setting asks for every connector tool, read-only ones too.
    CHECK(connector_default(true, Hint::unknown, true) == "ask");
    CHECK(connector_default(false, Hint::not_destructive, true) == "ask");
    CHECK(connector_default(false, Hint::destructive, true) == "ask");

    // Thread actions with the stricter setting off: create, model and message run; delete asks; other names ask.
    CHECK(thread_default("create", false) == "allow");
    CHECK(thread_default("model", false) == "allow");
    CHECK(thread_default("message", false) == "allow");
    CHECK(thread_default("delete", false) == "ask");
    CHECK(thread_default("fly", false) == "ask");
    CHECK(thread_default("", false) == "ask");

    // The stricter setting asks for all four thread actions.
    CHECK(thread_default("create", true) == "ask");
    CHECK(thread_default("model", true) == "ask");
    CHECK(thread_default("message", true) == "ask");
    CHECK(thread_default("delete", true) == "ask");

    // Commands that install software need a yes first.
    CHECK(command_needs_yes("winget install --id Git.Git -e") == "installs software");
    CHECK(command_needs_yes("pip install requests") == "installs software");
    CHECK(command_needs_yes("\"C:\\Python312\\python.exe\" -m pip install -r requirements.txt") == "installs software");
    CHECK(command_needs_yes("cd C:\\work && pip3 install numpy") == "installs software");
    CHECK(command_needs_yes("npm install -g typescript") == "installs software");
    CHECK(command_needs_yes("npm i -g typescript") == "installs software");
    CHECK(command_needs_yes("WINGET INSTALL Mozilla.Firefox") == "installs software");
    CHECK(command_needs_yes("choco install -y nodejs") == "installs software");
    CHECK(command_needs_yes("msiexec /i setup.msi /qn") == "installs software");
    CHECK(command_needs_yes("powershell -Command \"Install-Package Newtonsoft.Json\"") == "installs software");
    CHECK(command_needs_yes("dism /online /enable-feature /featurename:Microsoft-Hyper-V-All") == "installs software");
    CHECK(command_needs_yes("pnputil /add-driver driver.inf /install") == "installs software");

    // Commands that change a security setting need a yes first.
    CHECK(command_needs_yes("powershell -Command \"Set-MpPreference -DisableRealtimeMonitoring $true\"") == "changes a security setting");
    CHECK(command_needs_yes("netsh advfirewall set allprofiles state off") == "changes a security setting");
    CHECK(command_needs_yes("Set-ExecutionPolicy Unrestricted -Scope CurrentUser") == "changes a security setting");
    CHECK(command_needs_yes("net user guest /active:yes") == "changes a security setting");
    CHECK(command_needs_yes("net localgroup administrators newuser /add") == "changes a security setting");
    CHECK(command_needs_yes("sc stop WinDefend") == "changes a security setting");
    CHECK(command_needs_yes("reg add \"HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows Defender\" /v DisableAntiSpyware /t REG_DWORD /d 1 /f") == "changes a security setting");
    CHECK(command_needs_yes("schtasks /create /tn job /tr calc.exe /sc onlogon") == "changes a security setting");
    CHECK(command_needs_yes("icacls C:\\data /grant Everyone:F") == "changes a security setting");
    CHECK(command_needs_yes("certutil -addstore Root cert.cer") == "changes a security setting");
    CHECK(command_needs_yes("takeown /f C:\\data") == "changes a security setting");
    CHECK(command_needs_yes("bcdedit /set testsigning on") == "changes a security setting");

    // Everything else runs without a question, including plain listings of the same tools.
    CHECK(command_needs_yes("dir") == "");
    CHECK(command_needs_yes("echo hello") == "");
    CHECK(command_needs_yes("python build.py") == "");
    CHECK(command_needs_yes("npm test") == "");
    CHECK(command_needs_yes("pytest -q") == "");
    CHECK(command_needs_yes("git status") == "");
    CHECK(command_needs_yes("cmake --build build") == "");
    CHECK(command_needs_yes("winget list") == "");
    CHECK(command_needs_yes("pip list") == "");
    CHECK(command_needs_yes("sc query WinDefend") == "");
    CHECK(command_needs_yes("reg query HKLM\\SOFTWARE\\Microsoft") == "");
    CHECK(command_needs_yes("Get-MpPreference") == "");
    CHECK(command_needs_yes("net start") == "");
    CHECK(command_needs_yes("icacls C:\\data") == "");
    CHECK(command_needs_yes("xpip install x") == "");  // a phrase inside a longer word does not count

    // The check errs toward asking: a phrase is enough, even when the command only prints it.
    CHECK(command_needs_yes("echo pip install") == "installs software");

    // run_command's answer: a command that needs a yes is refused until confirmed is true.
    CHECK(command_refusal("dir", false) == "");
    CHECK(command_refusal("pip install x", true) == "");
    CHECK(command_refusal("pip install x", false) ==
          "Not run. This command installs software. Ask the person first, in chat. Run it again with confirmed set to true only after they say yes.");
    CHECK(command_refusal("sc stop WinDefend", false) ==
          "Not run. This command changes a security setting. Ask the person first, in chat. Run it again with confirmed set to true only after they say yes.");

    std::printf("%d of %d checks passed\n", g_checks - g_failed, g_checks);
    std::printf(g_failed ? "PERMISSIONS TESTS FAILED\n" : "PERMISSIONS TESTS OK\n");
    return g_failed ? 1 : 0;
}
