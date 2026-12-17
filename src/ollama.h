// Talks to Ollama on this PC (http://127.0.0.1:11434) with WinHTTP. Nothing leaves the PC.
#pragma once

#include <functional>
#include <optional>
#include <string>
#include <vector>

#include "json.h"
#include "tools.h"
#include "upstream.h"

namespace aether {

// The names of the models Ollama has. Nothing (and error set) if Ollama is not running.
std::optional<std::vector<std::string>> ollama_list(std::string& error);

// Asks a hearing model (LFM3 Omni) to write down a WAV clip. Returns the words ("" when nobody spoke), or
// nothing with error set. Waits up to two minutes: the first use also loads the model.
std::optional<std::string> ollama_transcribe(const std::string& model, const std::string& wav, std::string& error);

// Streams a reply from Ollama for a Messages API body. on_text gets each piece and returns false
// to stop; cancelled() is checked between reads. Same contract as Upstream::stream.
// With tools, the model may ask for them; each call runs through tools->run and the model reads the
// result, up to ToolBox::kMaxCallsPerReply calls. A model Ollama says cannot use tools answers without them.
std::optional<UpstreamError> ollama_stream(const std::string& ollama_name, const Json& request,
                                           const std::function<bool(const std::string&)>& on_text,
                                           const std::function<bool()>& cancelled, Usage& usage,
                                           ToolBox* tools = nullptr);

}  // namespace aether
