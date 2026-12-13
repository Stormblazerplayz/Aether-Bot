// Tests hearing's pure part: resampling to 16 kHz mono, the WAV header, loudness, the speech gate, picking the
// hearing model, and reading the model's answer. Runs on any system; the recorder itself needs Windows.
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "hearing.h"
#include "json.h"
#include "util.h"

using namespace aether;
using namespace aether::hearing;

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

static uint32_t u32(const std::string& s, size_t at) {
    uint32_t v = 0;
    for (int i = 3; i >= 0; --i) v = (v << 8) | static_cast<unsigned char>(s[at + i]);
    return v;
}

static void test_resampler() {
    // One second of 48 kHz stereo becomes one second of 16 kHz mono, fed in uneven pieces.
    const int in_rate = 48000;
    std::vector<float> stereo(static_cast<size_t>(in_rate) * 2);
    for (int i = 0; i < in_rate; ++i) {
        float v = 0.5f * std::sin(2.0f * 3.14159265f * 440.0f * i / in_rate);
        stereo[2 * i] = v;
        stereo[2 * i + 1] = v;
    }
    Resampler r(in_rate);
    std::vector<int16_t> out;
    size_t done = 0;
    const size_t pieces[] = {480, 1, 1023, 7777, 13};
    int k = 0;
    while (done < static_cast<size_t>(in_rate)) {
        size_t n = std::min(pieces[k++ % 5], static_cast<size_t>(in_rate) - done);
        r.push(stereo.data() + 2 * done, n, 2, out);
        done += n;
    }
    CHECK(out.size() >= 15999 && out.size() <= 16001);
    // The 440 Hz tone survives: sample 100 of the output is sample 300 of the input.
    const double expect = 0.5 * std::sin(2.0 * 3.14159265 * 440.0 * 300 / in_rate) * 32767.0;
    CHECK(std::abs(out[100] - expect) < 2.0);
    CHECK(std::abs(rms(out.data(), out.size()) - 0.3536f) < 0.01f);  // 0.5 / sqrt(2)

    // 44.1 kHz mono, and a 16 kHz input passes through unchanged.
    Resampler same(16000);
    std::vector<float> ramp = {0.0f, 0.25f, 0.5f, -0.5f};
    std::vector<int16_t> o2;
    same.push(ramp.data(), 4, 1, o2);
    CHECK(o2.size() == 4 && o2[1] == 8192 && o2[3] == -16384);
    Resampler cd(44100);
    std::vector<float> second(44100, 0.1f);
    std::vector<int16_t> o3;
    cd.push(second.data(), second.size(), 1, o3);
    CHECK(o3.size() >= 15999 && o3.size() <= 16001);
    // Clipping instead of wrapping.
    std::vector<float> loud = {2.0f, -2.0f};
    std::vector<int16_t> o4;
    Resampler(16000).push(loud.data(), 2, 1, o4);
    CHECK(o4.size() == 2 && o4[0] == 32767 && o4[1] == -32767);
}

static void test_wav() {
    std::vector<int16_t> s = {0, 1000, -1000, 32767};
    std::string w = wav_bytes(s);
    CHECK(w.size() == 44 + 8);
    CHECK(w.compare(0, 4, "RIFF") == 0 && w.compare(8, 8, "WAVEfmt ") == 0 && w.compare(36, 4, "data") == 0);
    CHECK(u32(w, 4) == 36 + 8);
    CHECK(u32(w, 24) == 16000);   // sample rate
    CHECK(u32(w, 28) == 32000);   // bytes a second
    CHECK(u32(w, 40) == 8);
    CHECK(static_cast<unsigned char>(w[46]) == (1000 & 0xFF) && static_cast<unsigned char>(w[47]) == (1000 >> 8));
    CHECK(wav_bytes({}).size() == 44);
}

static void test_gate() {
    SpeechGate g(0.02f, 1200, 100);
    for (int i = 0; i < 50; ++i) g.step(0.005f);  // a second of room noise
    CHECK(g.state() == SpeechGate::State::Waiting);
    g.step(0.1f);
    g.step(0.1f);
    g.step(0.005f);  // a click is not speech
    CHECK(g.state() == SpeechGate::State::Waiting);
    for (int i = 0; i < 5; ++i) g.step(0.1f);  // 100 ms of voice
    CHECK(g.state() == SpeechGate::State::Speaking);
    for (int i = 0; i < 40; ++i) g.step(i % 10 == 0 ? 0.001f : 0.08f);  // talking, short gaps
    CHECK(g.state() == SpeechGate::State::Speaking);
    for (int i = 0; i < 59; ++i) g.step(0.001f);  // 1.18 s of quiet
    CHECK(g.state() == SpeechGate::State::Speaking);
    g.step(0.001f);  // 1.2 s
    CHECK(g.state() == SpeechGate::State::Done);
    CHECK(g.step(0.5f) == SpeechGate::State::Done);
}

static void test_models() {
    CHECK(pick_ears_model({"qwen3:8b", "lfm2:24b"}).empty());
    CHECK(pick_ears_model({}).empty());
    CHECK(pick_ears_model({"hf.co/LiquidAI/LFM3-Omni-2B-GGUF:LFM3-Omni-2B-Q4_K_M.gguf", "lfm3-omni:latest", "lfm2.5:8b"}) ==
          "lfm3-omni:latest");
    CHECK(pick_ears_model({"hf.co/LiquidAI/LFM3-Omni-2B-GGUF:LFM3-Omni-2B-Q4_K_M.gguf", "lfm2:24b"}) ==
          "hf.co/LiquidAI/LFM3-Omni-2B-GGUF:LFM3-Omni-2B-Q4_K_M.gguf");
    CHECK(pick_ears_model({"lfm3:2b"}).empty());  // the text-only LFM3 cannot hear

    Json body = transcribe_body("lfm3-omni:latest", "RIFFdata");
    CHECK(body.get_str("model") == "lfm3-omni:latest");
    CHECK(body.at("stream").is_bool() && !body.at("stream").boolean(true));
    const Json& msg = body.at("messages").items()[0];
    CHECK(msg.get_str("role") == "user");
    CHECK(msg.at("images").size() == 1 && msg.at("images").items()[0].str() == base64_encode("RIFFdata"));
    CHECK(msg.get_str("content").find("[silence]") != std::string::npos);
    CHECK(body.at("options").at("temperature").dump() == "0" || body.at("options").at("temperature").dump() == "0.0");
}

static std::string reply(const std::string& content) {
    Json m = Json::object();
    m.set("role", "assistant");
    m.set("content", content);
    Json j = Json::object();
    j.set("message", m);
    j.set("done", true);
    return j.dump();
}

static void test_answers() {
    std::string error;
    auto a = parse_transcript(reply("  Hello Aether, what time is it?  "), error);
    CHECK(a && *a == "Hello Aether, what time is it?");
    auto q = parse_transcript(reply("\"Open my notes.\""), error);
    CHECK(q && *q == "Open my notes.");
    auto s = parse_transcript(reply("[silence]"), error);
    CHECK(s && s->empty());
    auto e = parse_transcript(reply(""), error);
    CHECK(e && e->empty());
    error.clear();
    CHECK(!parse_transcript("{\"error\":\"model not found\"}", error) && error.find("model not found") != std::string::npos);
    CHECK(!parse_transcript("not json", error));
    auto loop = parse_transcript(reply("so the the the the the the the plan is fine"), error);
    CHECK(loop && *loop == "so the the plan is fine");
    CHECK(without_loops("go home go home go home go home now") == "go home go home now");
    CHECK(without_loops("yes yes yes") == "yes yes yes");  // three times is still speech
    CHECK(without_loops("") == "");
}

int main() {
    test_resampler();
    test_wav();
    test_gate();
    test_models();
    test_answers();
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
