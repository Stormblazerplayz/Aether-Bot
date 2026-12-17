// The recorder for hearing: WASAPI capture from the default microphone, or loopback from the default playback
// device ("what this PC plays"). The sound goes straight into a 16 kHz mono clip in memory; nothing touches disk.
#include "hearing.h"

#include <chrono>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <audioclient.h>
#include <mmdeviceapi.h>
#include <mmreg.h>
#endif

namespace aether::hearing {

#ifdef _WIN32
namespace {
const GUID kPcm = {0x00000001, 0x0000, 0x0010, {0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71}};
const GUID kFloat = {0x00000003, 0x0000, 0x0010, {0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71}};

bool sub_is(const WAVEFORMATEX* f, const GUID& g) {
    if (f->wFormatTag != WAVE_FORMAT_EXTENSIBLE || f->cbSize < 22) return false;
    return IsEqualGUID(reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(f)->SubFormat, g) != 0;
}
}  // namespace
#endif

Recorder::~Recorder() {
    running_ = false;
    if (thread_.joinable()) thread_.join();
}

bool Recorder::start(const std::string& source, bool auto_stop, std::string& error) {
    if (source != "mic" && source != "system") {
        error = "Choose the microphone or this PC's sound.";
        return false;
    }
#ifndef _WIN32
    (void)auto_stop;
    error = "Hearing works on Windows only.";
    return false;
#else
    if (running_) {
        error = "Aether is already listening.";
        return false;
    }
    if (thread_.joinable()) thread_.join();
    {
        std::lock_guard<std::mutex> guard(lock_);
        clip_.clear();
        status_ = ClipStatus{};
        status_.recording = true;
        error_.clear();
    }
    start_result_ = 0;
    running_ = true;
    thread_ = std::thread([this, source, auto_stop] { run(source, auto_stop); });
    // The device opens within a moment; a failure (no microphone, access off) is reported here.
    for (int i = 0; i < 300 && start_result_ == 0; ++i) Sleep(10);
    if (start_result_ != 1) {
        running_ = false;
        if (thread_.joinable()) thread_.join();
        std::lock_guard<std::mutex> guard(lock_);
        status_.recording = false;
        error = error_.empty() ? "The sound device did not start." : error_;
        return false;
    }
    return true;
#endif
}

std::vector<int16_t> Recorder::stop() {
    running_ = false;
    if (thread_.joinable()) thread_.join();
    std::lock_guard<std::mutex> guard(lock_);
    status_.recording = false;
    std::vector<int16_t> out;
    out.swap(clip_);
    return out;
}

ClipStatus Recorder::status() const {
    std::lock_guard<std::mutex> guard(lock_);
    return status_;
}

void Recorder::run(std::string source, bool auto_stop) {
#ifndef _WIN32
    (void)source;
    (void)auto_stop;
    start_result_ = -1;
#else
    const HRESULT init = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    const bool com = SUCCEEDED(init);
    IMMDeviceEnumerator* enumerator = nullptr;
    IMMDevice* device = nullptr;
    IAudioClient* client = nullptr;
    IAudioCaptureClient* capture = nullptr;
    WAVEFORMATEX* format = nullptr;
    bool started = false;
    const bool system = source == "system";

    auto fail = [&](const char* why) {
        std::lock_guard<std::mutex> guard(lock_);
        error_ = why;
        start_result_ = -1;
    };
    HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof(IMMDeviceEnumerator),
                                  reinterpret_cast<void**>(&enumerator));
    if (SUCCEEDED(hr)) hr = enumerator->GetDefaultAudioEndpoint(system ? eRender : eCapture, eConsole, &device);
    if (FAILED(hr)) {
        fail(system ? "This PC has no sound output to listen to." : "No microphone was found. Plug one in, then try again.");
    } else if (FAILED(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(&client))) ||
               FAILED(client->GetMixFormat(&format))) {
        fail("The sound device could not be opened.");
    } else {
        hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED, system ? AUDCLNT_STREAMFLAGS_LOOPBACK : 0, 2000000, 0, format,
                                nullptr);
        if (hr == E_ACCESSDENIED) {
            fail("Windows blocked the microphone. Turn on Settings > Privacy & security > Microphone > "
                 "\"Let desktop apps access your microphone\", then try again.");
        } else if (FAILED(hr) || FAILED(client->GetService(__uuidof(IAudioCaptureClient), reinterpret_cast<void**>(&capture))) ||
                   FAILED(client->Start())) {
            fail("The sound device could not start.");
        } else {
            started = true;
            start_result_ = 1;
        }
    }

    if (started) {
        const bool is_float = format->wFormatTag == WAVE_FORMAT_IEEE_FLOAT || sub_is(format, kFloat);
        const bool is_pcm16 = !is_float && format->wBitsPerSample == 16 &&
                              (format->wFormatTag == WAVE_FORMAT_PCM || sub_is(format, kPcm));
        const int channels = format->nChannels ? format->nChannels : 1;
        Resampler resampler(static_cast<int>(format->nSamplesPerSec));
        SpeechGate gate;
        std::vector<float> scratch;
        std::vector<int16_t> piece;
        size_t gated = 0;  // samples of the clip the gate has looked at
        const size_t chunk = kRate * kChunkMs / 1000;
        const size_t max_samples = static_cast<size_t>(kRate) * kMaxSeconds;
        while (running_) {
            Sleep(15);
            UINT32 packet = 0;
            if (FAILED(capture->GetNextPacketSize(&packet))) break;
            piece.clear();
            while (packet != 0) {
                BYTE* data = nullptr;
                UINT32 frames = 0;
                DWORD flags = 0;
                if (FAILED(capture->GetBuffer(&data, &frames, &flags, nullptr, nullptr))) break;
                const size_t count = static_cast<size_t>(frames) * channels;
                scratch.assign(count, 0.0f);
                if (!(flags & AUDCLNT_BUFFERFLAGS_SILENT)) {
                    if (is_float) {
                        const float* f = reinterpret_cast<const float*>(data);
                        scratch.assign(f, f + count);
                    } else if (is_pcm16) {
                        const short* p = reinterpret_cast<const short*>(data);
                        for (size_t i = 0; i < count; ++i) scratch[i] = p[i] / 32768.0f;
                    }
                }
                resampler.push(scratch.data(), frames, channels, piece);
                capture->ReleaseBuffer(frames);
                if (FAILED(capture->GetNextPacketSize(&packet))) packet = 0;
            }
            bool end = false;
            {
                std::lock_guard<std::mutex> guard(lock_);
                clip_.insert(clip_.end(), piece.begin(), piece.end());
                if (clip_.size() > max_samples) clip_.resize(max_samples);
                while (gated + chunk <= clip_.size()) {
                    const float level = rms(clip_.data() + gated, chunk);
                    status_.level = level;
                    gate.step(level);
                    gated += chunk;
                }
                status_.seconds = static_cast<double>(clip_.size()) / kRate;
                status_.heard_speech = gate.state() != SpeechGate::State::Waiting;
                if (clip_.size() >= max_samples) end = true;
                if (auto_stop && gate.state() == SpeechGate::State::Done) end = true;
                if (end) {
                    status_.ended_by_itself = true;
                    status_.recording = false;
                }
            }
            if (end) break;
        }
    }
    if (started && client) client->Stop();
    if (capture) capture->Release();
    if (format) CoTaskMemFree(format);
    if (client) client->Release();
    if (device) device->Release();
    if (enumerator) enumerator->Release();
    if (com) CoUninitialize();
    running_ = false;
#endif
}

}  // namespace aether::hearing
