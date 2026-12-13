// Hearing: Aether listens to the microphone or to what this PC plays, and a model that can hear (LFM3 Omni,
// run by Ollama on this PC) writes down what was said. The words go into the chat as the user's message.
//
// Nothing is saved to disk: the sound lives in memory as one 16 kHz mono clip, is handed to Ollama on
// 127.0.0.1, and is dropped as soon as the words come back. This file is the pure part, tested on its own:
// turning captured sound into that clip, spotting where speech starts and ends, picking the hearing model,
// and the request and answer of the transcription. The capture itself is in hearing_win.cpp.
#pragma once

#include <atomic>
#include <cstdint>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include "json.h"

namespace aether::hearing {

inline constexpr int kRate = 16000;          // what the hearing model takes
inline constexpr int kMaxSeconds = 60;       // one clip; a longer one is cut
inline constexpr int kChunkMs = 20;          // the speech gate looks at the sound this often

// Turns captured sound (any rate, any channel count, floats -1..1) into 16 kHz mono 16-bit samples, a piece at
// a time, so a long clip is never held twice. Linear interpolation is enough for speech.
class Resampler {
public:
    explicit Resampler(int in_rate);
    void push(const float* interleaved, size_t frames, int channels, std::vector<int16_t>& out);

private:
    double step_;
    double pos_ = 0.0;   // where the next output sample falls, in input frames from the last kept frame
    float last_ = 0.0f;  // the last input frame (mono), for interpolating across pieces
    bool have_last_ = false;
};

// A WAV file (RIFF, PCM 16-bit mono) holding the samples.
std::string wav_bytes(const std::vector<int16_t>& samples, int rate = kRate);

// The loudness of a piece of samples, as root mean square from 0 to 1.
float rms(const int16_t* samples, size_t count);

// Decides, 20 ms at a time, when speech started and when it has ended, for the "always listening" mode and
// for a Hear press that should stop by itself after the speaker stops.
class SpeechGate {
public:
    enum class State { Waiting, Speaking, Done };
    // threshold: the loudness that counts as speech. quiet_ms: silence after speech that ends it.
    explicit SpeechGate(float threshold = 0.02f, int quiet_ms = 1200, int start_ms = 100);
    State step(float level);  // one kChunkMs chunk
    State state() const { return state_; }
    int speech_ms() const { return speech_ms_; }

private:
    float threshold_;
    int quiet_ms_, start_ms_;
    int loud_run_ms_ = 0, quiet_run_ms_ = 0, speech_ms_ = 0;
    State state_ = State::Waiting;
};

// The model Aether hears with, from Ollama's list: an LFM3 Omni, preferring the plain "lfm3-omni" names.
// Empty when there is none.
std::string pick_ears_model(const std::vector<std::string>& ollama_names);

// The /api/chat body that asks the model to write down the clip (Ollama takes audio in the images list).
Json transcribe_body(const std::string& model, const std::string& wav);

// The words from Ollama's answer. Nothing (and error set) for an error or an answer with no words.
// "[silence]" (or an empty answer) means nobody spoke: that is returned as an empty string, not an error.
std::optional<std::string> parse_transcript(const std::string& response_body, std::string& error);

// Words the model repeats in a loop ("the the the ...") are a known failure on noise: cut it back.
std::string without_loops(const std::string& text);

// ---- the recorder (Windows; elsewhere start() says it cannot hear)

struct ClipStatus {
    bool recording = false;
    double seconds = 0.0;   // of sound captured so far
    float level = 0.0f;     // the latest loudness, for the page's meter
    bool heard_speech = false;
    bool ended_by_itself = false;  // auto mode: the speaker stopped, or the time ran out
};

class Recorder {
public:
    Recorder() = default;
    ~Recorder();
    Recorder(const Recorder&) = delete;
    Recorder& operator=(const Recorder&) = delete;

    // source: "mic" or "system". auto_stop: end after speech and a pause. Returns false with error set.
    bool start(const std::string& source, bool auto_stop, std::string& error);
    // Ends the recording and hands back the clip (16 kHz mono). Safe to call when nothing records.
    std::vector<int16_t> stop();
    ClipStatus status() const;

private:
    void run(std::string source, bool auto_stop);

    mutable std::mutex lock_;
    std::vector<int16_t> clip_;
    ClipStatus status_;
    std::string error_;
    std::atomic<bool> running_{false};
    std::thread thread_;
    std::atomic<int> start_result_{0};  // 0 waiting, 1 started, -1 failed
};

}  // namespace aether::hearing
