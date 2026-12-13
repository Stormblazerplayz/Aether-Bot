#include "loopback.h"

#include <windows.h>
#include <audioclient.h>
#include <mmdeviceapi.h>
#include <mmreg.h>
#include <ksmedia.h>

#include <algorithm>
#include <vector>

namespace {
// The two sample formats a shared-mode mix can use (ksmedia.h). Written out so no extra library is needed.
const GUID kSubtypePcm = {0x00000001, 0x0000, 0x0010, {0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71}};
const GUID kSubtypeFloat = {0x00000003, 0x0000, 0x0010, {0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71}};
}  // namespace

namespace aether {

namespace {
constexpr REFERENCE_TIME kBufferHundredNs = 2000000;  // 200 ms of shared-mode buffer

bool is_float_format(const WAVEFORMATEX* f) {
    if (f->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) return true;
    if (f->wFormatTag == WAVE_FORMAT_EXTENSIBLE && f->cbSize >= 22) {
        const auto* ext = reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(f);
        return IsEqualGUID(ext->SubFormat, kSubtypeFloat) != 0;
    }
    return false;
}

bool is_pcm16_format(const WAVEFORMATEX* f) {
    if (f->wFormatTag == WAVE_FORMAT_PCM) return f->wBitsPerSample == 16;
    if (f->wFormatTag == WAVE_FORMAT_EXTENSIBLE && f->cbSize >= 22) {
        const auto* ext = reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(f);
        return IsEqualGUID(ext->SubFormat, kSubtypePcm) && f->wBitsPerSample == 16;
    }
    return false;
}
}  // namespace

SystemLevel& SystemLevel::instance() {
    static SystemLevel one;
    return one;
}

float SystemLevel::level() {
    bool expected = false;
    if (started_.compare_exchange_strong(expected, true)) start();
    return level_.load();
}

void SystemLevel::start() {
    running_ = true;
    thread_ = std::thread([this] { run(); });
}

SystemLevel::~SystemLevel() {
    running_ = false;
    if (thread_.joinable()) thread_.join();
}

// Reads the default playback device's output a packet at a time. Any failure leaves the level at 0 and the
// page keeps its calm idle look; nothing is shown as an error.
void SystemLevel::run() {
    const HRESULT init = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    const bool com = SUCCEEDED(init);
    IMMDeviceEnumerator* enumerator = nullptr;
    IMMDevice* device = nullptr;
    IAudioClient* client = nullptr;
    IAudioCaptureClient* capture = nullptr;
    WAVEFORMATEX* format = nullptr;
    bool started = false;
    LevelSmoother smoother;

    auto release_all = [&] {
        if (started && client) client->Stop();
        if (capture) capture->Release();
        if (format) CoTaskMemFree(format);
        if (client) client->Release();
        if (device) device->Release();
        if (enumerator) enumerator->Release();
        if (com) CoUninitialize();
        capture = nullptr;
        format = nullptr;
        client = nullptr;
        device = nullptr;
        enumerator = nullptr;
    };

    if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof(IMMDeviceEnumerator),
                                reinterpret_cast<void**>(&enumerator))) ||
        FAILED(enumerator->GetDefaultAudioEndpoint(eRender, eConsole, &device)) ||
        FAILED(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(&client))) ||
        FAILED(client->GetMixFormat(&format)) ||
        FAILED(client->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, kBufferHundredNs, 0, format,
                                  nullptr)) ||
        FAILED(client->GetService(__uuidof(IAudioCaptureClient), reinterpret_cast<void**>(&capture))) ||
        FAILED(client->Start())) {
        release_all();
        return;
    }
    started = true;
    const bool float_samples = is_float_format(format);
    const bool pcm16 = !float_samples && is_pcm16_format(format);
    const WORD channels = format->nChannels ? format->nChannels : 2;
    std::vector<float> scratch;

    while (running_) {
        Sleep(20);
        UINT32 packet = 0;
        if (FAILED(capture->GetNextPacketSize(&packet))) break;
        float loudest = 0.0f;
        while (packet != 0) {
            BYTE* data = nullptr;
            UINT32 frames = 0;
            DWORD flags = 0;
            if (FAILED(capture->GetBuffer(&data, &frames, &flags, nullptr, nullptr))) break;
            const size_t count = static_cast<size_t>(frames) * channels;
            if (flags & AUDCLNT_BUFFERFLAGS_SILENT || count == 0) {
                // Silence adds nothing to the loudest reading of this round.
            } else if (float_samples) {
                loudest = std::max(loudest, block_level(reinterpret_cast<const float*>(data), count));
            } else if (pcm16) {
                scratch.resize(count);
                const auto* pcm = reinterpret_cast<const short*>(data);
                for (size_t i = 0; i < count; ++i) scratch[i] = static_cast<float>(pcm[i]) / 32768.0f;
                loudest = std::max(loudest, block_level(scratch.data(), count));
            }
            capture->ReleaseBuffer(frames);
            if (FAILED(capture->GetNextPacketSize(&packet))) packet = 0;
        }
        level_ = smoother.step(loudest);
        active_ = level_.load() > 0.02f;
    }
    level_ = 0.0f;
    active_ = false;
    release_all();
}

}  // namespace aether
