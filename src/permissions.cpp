#include "permissions.h"

#include <cctype>
#include <cstddef>

namespace aether::permissions {

std::string connector_default(bool read_only, Hint hint, bool ask_first) {
    if (ask_first) return "ask";
    if (read_only) return "allow";
    if (hint == Hint::not_destructive) return "allow";
    return "ask";
}

std::string thread_default(const std::string& action, bool ask_first) {
    if (ask_first) return "ask";
    if (action == "create" || action == "model" || action == "message") return "allow";
    return "ask";
}

namespace {

bool is_word(char c) {
    return std::isalnum(static_cast<unsigned char>(c)) || c == '_';
}

// The command in lower case, with quotes, tabs and line breaks made into spaces, ".exe" removed and runs of spaces made
// one. It starts and ends with a space, so a phrase at either end still matches with a space on each side.
std::string normalize(const std::string& command) {
    std::string s = " ";
    for (char c : command) {
        const unsigned char u = static_cast<unsigned char>(c);
        if (u == '"' || u == '\'' || u == '\t' || u == '\r' || u == '\n') s += ' ';
        else s += static_cast<char>(std::tolower(u));
    }
    for (std::size_t at = s.find(".exe"); at != std::string::npos; at = s.find(".exe", at)) s.erase(at, 4);
    std::string out = " ";
    for (char c : s) {
        if (c == ' ' && out.back() == ' ') continue;
        out += c;
    }
    if (out.back() != ' ') out += ' ';
    return out;
}

// True when the phrase occurs as whole words: a phrase that starts or ends with a letter may not sit inside a longer word.
bool has_phrase(const std::string& text, const std::string& phrase) {
    for (std::size_t at = text.find(phrase); at != std::string::npos; at = text.find(phrase, at + 1)) {
        const std::size_t end = at + phrase.size();
        const bool starts_ok = at == 0 || !is_word(phrase.front()) || !is_word(text[at - 1]);
        const bool ends_ok = end >= text.size() || !is_word(phrase.back()) || !is_word(text[end]);
        if (starts_ok && ends_ok) return true;
    }
    return false;
}

// Phrases for commands that install software or packages (lower case). "npm i " and ".msi " end or start with a space on purpose.
const char* const kInstallPhrases[] = {
    "winget install", "winget upgrade", "choco install", "choco upgrade", "scoop install",
    "pip install", "pip3 install", "pipx install", "conda install", "apt install", "apt-get install", "yum install",
    "dnf install", "brew install", "npm install", "npm i ", "npm ci", "yarn add", "yarn install", "pnpm add",
    "pnpm install", "bun add", "bun install", "cargo install", "go install", "gem install", "dotnet tool install",
    "dotnet add package", "install-package", "install-module", "install-script", "install-windowsfeature",
    "add-appxpackage", "msiexec", ".msi ", "devcon install", "enable-windowsoptionalfeature", "/enable-feature",
    "/add-package", "/add-capability", "/add-driver",
};

// Phrases for commands that change a security setting: Defender, the firewall, the execution policy, accounts, services,
// the registry, certificates, boot settings and scheduled tasks.
const char* const kSecurityPhrases[] = {
    "set-mppreference", "add-mppreference", "remove-mppreference", "mpcmdrun", "set-mpcomputerstatus",
    "disableantispyware", "disablerealtimemonitoring", "disableantivirus", "tamperprotection",
    "netsh advfirewall", "netsh firewall", "set-netfirewallprofile", "new-netfirewallrule", "remove-netfirewallrule",
    "set-netfirewallrule", "enable-netfirewallrule", "disable-netfirewallrule", "set-netfirewallsetting",
    "set-executionpolicy", "net user ", "net localgroup ", "new-localuser", "set-localuser", "remove-localuser",
    "add-localgroupmember", "remove-localgroupmember", "sc config", "sc stop", "sc delete", "sc create", "sc failure",
    "net stop ", "stop-service", "set-service", "new-service", "remove-service", "reg add", "reg delete", "reg import",
    "regedit", "set-itemproperty", "new-itemproperty", "remove-itemproperty", "takeown ", "-addstore",
    "import-certificate", "import-pfxcertificate", "bcdedit", "schtasks /create", "schtasks /change",
    "register-scheduledtask", "new-scheduledtask",
};

}  // namespace

std::string command_needs_yes(const std::string& command) {
    const std::string text = normalize(command);
    for (const char* phrase : kInstallPhrases) {
        if (has_phrase(text, phrase)) return "installs software";
    }
    for (const char* phrase : kSecurityPhrases) {
        if (has_phrase(text, phrase)) return "changes a security setting";
    }
    // icacls changes permissions only with one of these switches; a plain listing needs no yes.
    if (has_phrase(text, "icacls ") && (has_phrase(text, "/grant") || has_phrase(text, "/setowner") ||
                                         has_phrase(text, "/deny") || has_phrase(text, "/reset"))) {
        return "changes a security setting";
    }
    return "";
}

std::string command_refusal(const std::string& command, bool confirmed) {
    const std::string reason = command_needs_yes(command);
    if (reason.empty() || confirmed) return "";
    return "Not run. This command " + reason +
           ". Ask the person first, in chat. Run it again with confirmed set to true only after they say yes.";
}

}  // namespace aether::permissions
