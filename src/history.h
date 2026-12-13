// The part of a chat that is sent to the model: the newest messages that fit a size limit.
// Pure: no files, no network, so it runs (and is tested) on any system.
#pragma once

#include <cstddef>

#include "json.h"

namespace aether {

// The newest messages of a chat whose text adds up to at most max_chars bytes. The cut never leaves the
// model a reply first: the first message kept is always the person's. The newest message is always kept,
// even when it is longer than the limit on its own.
Json trim_history(const Json& messages, size_t max_chars);

// The messages of a chat with the leftovers of earlier builds removed: a hidden hello, the reply it drew, an old
// "Hello, I am Lightning" greeting, and any assistant message with no text (an error only).
Json without_old_noise(const Json& messages);

}  // namespace aether
