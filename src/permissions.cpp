#include "permissions.h"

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

}  // namespace aether::permissions
