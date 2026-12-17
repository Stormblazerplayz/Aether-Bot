#include "hearing.h"

#include <algorithm>
#include <cctype>
#include <cmath>

#include "util.h"

namespace aether::hearing {

Resampler::Resampler(int in_rate) : step_(static_cast<double>(in_rate > 0 ? in_rate : kRate) / kRate) {}

void Resampler::push(const float* interleaved, size_t frames, int channels, std::vector<int16_t>& out) {
    if (channels < 1) channels = 1;
    auto mono = [&](size_t i) {
        float sum = 0.0f;
        for (int c = 0; c < channels; ++c) sum += interleaved[i * static_cast<size_t>(channels) + c];
        return sum / static_cast<float>(channels);
    };
    auto put = [&](float v) {
        v = std::clamp(v, -1.0f, 1.0f);
        out.push_back(static_cast<int16_t>(std::lround(v * 32767.0f)));
    };
    // Frame -1 is the last frame of the previous piece; pos_ counts from it.
    for (size_t i = 0; i < frames; ++i) {
        const float cur = mono(i);
        if (!have_last_) {
            last_ = cur;
            have_last_ = true;
            put(cur);
            pos_ = step_;
            continue;
        }
        // Output samples that fall between last_ (at 0) and cur (at 1).
        while (pos_ <= 1.0) {
            put(last_ + (cur - last_) * static_cast<float>(pos_));
            pos_ += step_;
        }
        pos_ -= 1.0;
        last_ = cur;
    }
}

static void put_u32(std::string& s, uint32_t v) {
    for (int i = 0; i < 4; ++i) s.push_back(static_cast<char>((v >> (8 * i)) & 0xFF));
}
static void put_u16(std::string& s, uint16_t v) {
    s.push_back(static_cast<char>(v & 0xFF));
    s.push_back(static_cast<char>(v >> 8));
}

std::string wav_bytes(const std::vector<int16_t>& samples, int rate) {
    const uint32_t data = static_cast<uint32_t>(samples.size() * 2);
    std::string s;
    s.reserve(44 + data);
    s += "RIFF";
    put_u32(s, 36 + data);
    s += "WAVEfmt ";
    put_u32(s, 16);
    put_u16(s, 1);  // PCM
    put_u16(s, 1);  // mono
    put_u32(s, static_cast<uint32_t>(rate));
    put_u32(s, static_cast<uint32_t>(rate) * 2);
    put_u16(s, 2);
    put_u16(s, 16);
    s += "data";
    put_u32(s, data);
    for (int16_t v : samples) put_u16(s, static_cast<uint16_t>(v));
    return s;
}

float rms(const int16_t* samples, size_t count) {
    if (!count) return 0.0f;
    double sum = 0.0;
    for (size_t i = 0; i < count; ++i) {
        double v = samples[i] / 32768.0;
        sum += v * v;
    }
    return static_cast<float>(std::sqrt(sum / static_cast<double>(count)));
}

SpeechGate::SpeechGate(float threshold, int quiet_ms, int start_ms)
    : threshold_(threshold), quiet_ms_(quiet_ms), start_ms_(start_ms) {}

SpeechGate::State SpeechGate::step(float level) {
    if (state_ == State::Done) return state_;
    const bool loud = level >= threshold_;
    if (state_ == State::Waiting) {
        loud_run_ms_ = loud ? loud_run_ms_ + kChunkMs : 0;
        if (loud_run_ms_ >= start_ms_) {
            state_ = State::Speaking;
            speech_ms_ = loud_run_ms_;
        }
        return state_;
    }
    speech_ms_ += kChunkMs;
    quiet_run_ms_ = loud ? 0 : quiet_run_ms_ + kChunkMs;
    if (quiet_run_ms_ >= quiet_ms_) state_ = State::Done;
    return state_;
}

static std::string lower(std::string s) {
    for (char& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

std::string pick_ears_model(const std::vector<std::string>& names) {
    std::string best;
    int best_score = 0;
    for (const std::string& n : names) {
        const std::string l = lower(n);
        if (l.find("lfm3") == std::string::npos || l.find("omni") == std::string::npos) continue;
        int score = 1;
        if (l.rfind("lfm3-omni", 0) == 0) score += 2;  // the plain name Ollama's library uses
        if (l.find(":latest") != std::string::npos) score += 1;
        if (score > best_score) {
            best_score = score;
            best = n;
        }
    }
    return best;
}

Json transcribe_body(const std::string& model, const std::string& wav) {
    Json msg = Json::object();
    msg.set("role", "user");
    msg.set("content",
            "Write down exactly what is said in this audio, word for word, in the language that is spoken. "
            "Reply with only those words, nothing else. If nobody speaks, reply with: [silence]");
    Json images = Json::array();
    images.push(base64_encode(wav));  // Ollama reads audio from the images list for audio models
    msg.set("images", std::move(images));
    Json messages = Json::array();
    messages.push(std::move(msg));
    Json options = Json::object();
    options.set("temperature", 0.0);
    options.set("num_predict", 400LL);
    options.set("repeat_penalty", 1.15);
    Json body = Json::object();
    body.set("model", model);
    body.set("messages", std::move(messages));
    body.set("stream", false);
    body.set("options", std::move(options));
    body.set("keep_alive", "5m");
    return body;
}

std::string without_loops(const std::string& text) {
    // Words, keeping their original spelling.
    std::vector<std::string> words;
    std::string w;
    for (char c : text) {
        if (std::isspace(static_cast<unsigned char>(c))) {
            if (!w.empty()) words.push_back(w), w.clear();
        } else {
            w += c;
        }
    }
    if (!w.empty()) words.push_back(w);
    // A phrase of 1 to 6 words said more than 3 times in a row keeps only its first 2 times.
    std::vector<std::string> out;
    size_t i = 0;
    while (i < words.size()) {
        bool cut = false;
        for (size_t len = 1; len <= 6 && !cut; ++len) {
            size_t reps = 1;
            while (i + (reps + 1) * len <= words.size()) {
                bool same = true;
                for (size_t k = 0; k < len && same; ++k) same = lower(words[i + k]) == lower(words[i + reps * len + k]);
                if (!same) break;
                ++reps;
            }
            if (reps > 3) {
                for (size_t r = 0; r < 2; ++r)
                    for (size_t k = 0; k < len; ++k) out.push_back(words[i + k]);
                i += reps * len;
                cut = true;
            }
        }
        if (!cut) out.push_back(words[i++]);
    }
    std::string joined;
    for (const std::string& x : out) joined += (joined.empty() ? "" : " ") + x;
    return joined;
}

std::optional<std::string> parse_transcript(const std::string& body, std::string& error) {
    Json j;
    if (!Json::parse(body, j) || !j.is_object()) {
        error = "The hearing model sent an answer Aether could not read.";
        return std::nullopt;
    }
    if (const Json* e = j.find("error")) {
        error = "Ollama: " + (e->is_string() ? e->str() : std::string("an error"));
        return std::nullopt;
    }
    std::string text = trim(j.at("message").get_str("content"));
    // Quotes around the whole answer are the model's, not the speaker's.
    while (text.size() >= 2 && ((text.front() == '"' && text.back() == '"') || (text.front() == '\'' && text.back() == '\''))) {
        text = trim(text.substr(1, text.size() - 2));
    }
    const std::string l = lower(text);
    if (text.empty() || l == "[silence]" || l == "silence" || l == "(silence)") return std::string();
    return without_loops(text);
}

}  // namespace aether::hearing
