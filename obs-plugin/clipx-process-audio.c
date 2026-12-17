#define COBJMACROS
#include <obs-module.h>
#include <obs-frontend-api.h>
#include <sys/stat.h>
#include <util/bmem.h>
#include <util/platform.h>
#include <stdio.h>
#include <windows.h>
#include <audioclient.h>
#include <mmdeviceapi.h>
#include <audiopolicy.h>
#include "obs-websocket-api.h"

static const GUID CLIPX_IID_IUnknown = {0x00000000, 0x0000, 0x0000, {0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}};
static const GUID CLIPX_IID_IAgileObject = {0x94ea2b94, 0xe9cc, 0x49e0, {0xc0, 0xff, 0xee, 0x64, 0xca, 0x8f, 0x5b, 0x90}};
static const GUID CLIPX_IID_IActivateAudioInterfaceCompletionHandler = {0x41d949ab, 0x9862, 0x444a, {0x80, 0xf6, 0xc2, 0x61, 0x33, 0x4d, 0xa5, 0xeb}};
static const GUID CLIPX_IID_IAudioClient = {0x1cb9ad4c, 0xdbfa, 0x4c32, {0xb1, 0x78, 0xc2, 0xf5, 0x68, 0xa7, 0x03, 0xb2}};
static const GUID CLIPX_IID_IAudioCaptureClient = {0xc8adbd64, 0xe71e, 0x48a0, {0xa4, 0xde, 0x18, 0x5c, 0x39, 0x5c, 0xd3, 0x17}};
static const GUID CLIPX_CLSID_MMDeviceEnumerator = {0xbcde0395, 0xe52f, 0x467c, {0x8e, 0x3d, 0xc4, 0x57, 0x92, 0x91, 0x69, 0x2e}};
static const GUID CLIPX_IID_IMMDeviceEnumerator = {0xa95664d2, 0x9614, 0x4f35, {0xa7, 0x46, 0xde, 0x8d, 0xb6, 0x36, 0x17, 0xe6}};
static const GUID CLIPX_IID_IMMNotificationClient = {0x7991eec9, 0x7e89, 0x4d85, {0x83, 0x90, 0x6c, 0x70, 0x3c, 0xec, 0x60, 0xc0}};
static const GUID CLIPX_IID_IAudioSessionManager2 = {0x77aa99a0, 0x1bd6, 0x484f, {0x8b, 0xc7, 0x2c, 0x65, 0x4c, 0x9a, 0x9b, 0x6f}};
static const GUID CLIPX_IID_IAudioSessionNotification = {0x641dd20b, 0x4d41, 0x49cc, {0xab, 0xa3, 0x17, 0x4b, 0x94, 0x77, 0xbb, 0x08}};
static const GUID CLIPX_IID_IAudioSessionControl2 = {0xbfb7ff88, 0x7239, 0x4fc9, {0x8f, 0xa2, 0x07, 0xc9, 0x50, 0xbe, 0x9c, 0x6d}};

OBS_DECLARE_MODULE()

#define SAMPLE_RATE 48000
#define CHANNELS 2
#define BYTES_PER_FRAME (CHANNELS * sizeof(float))
#define CHUNK_FRAMES SAMPLE_RATE
#define CHUNK_SAMPLES (CHUNK_FRAMES * CHANNELS)
#define MAX_CHUNKS 1024
#define WINDOW_MARGIN_SECONDS 10
#define CONTIGUOUS_FRAMES (SAMPLE_RATE / 100)
#define TICKS_PER_SECOND 10000000ULL
#define NS_PER_SECOND 1000000000ULL
#define RECORD_LEAD_SECONDS 2

struct loopback_params {
	DWORD activation_type;
	DWORD process_id;
	DWORD mode;
};

struct activation {
	IActivateAudioInterfaceCompletionHandler iface;
	LONG refs;
	HANDLE done;
	IAudioClient *client;
};

struct ring {
	SRWLOCK lock;
	LONG refs;
	DWORD pid;
	UINT64 start_frame;
	UINT64 end_frame;
	UINT64 tags[MAX_CHUNKS];
	int16_t *chunks[MAX_CHUNKS];
	FILE *record;
	UINT64 record_second;
};

struct capture {
	obs_source_t *source;
	DWORD pid;
	HANDLE stop;
	HANDLE thread;
	struct ring *ring;
	struct capture *next;
};

static volatile LONG window_seconds = 0;
static SRWLOCK captures_lock = SRWLOCK_INIT;
static struct capture *captures = NULL;
static struct ring **retired = NULL;
static size_t retired_count = 0;
static struct ring *mix_ring = NULL;
static volatile LONG64 paused_frames = 0;
static volatile LONG64 paused_at = 0;
static bool recording = false;
static bool record_failed = false;
static UINT64 record_first_second = 0;
static unsigned record_files = 0;
static char record_dir[4096];
static SRWLOCK record_lock = SRWLOCK_INIT;
static HANDLE record_stop = NULL;
static HANDLE record_thread = NULL;

static UINT64 to_frame(UINT64 time, UINT64 units_per_second)
{
	return time / units_per_second * SAMPLE_RATE + time % units_per_second * SAMPLE_RATE / units_per_second;
}

static UINT64 now_frame(void)
{
	LARGE_INTEGER now, frequency;
	QueryPerformanceCounter(&now);
	QueryPerformanceFrequency(&frequency);
	return to_frame(now.QuadPart, frequency.QuadPart);
}

static UINT64 media_now_frame(void)
{
	return now_frame() - (UINT64)paused_frames;
}

static struct ring *ring_create(DWORD pid)
{
	struct ring *ring = calloc(1, sizeof(*ring));
	InitializeSRWLock(&ring->lock);
	ring->refs = 1;
	ring->pid = pid;
	return ring;
}

static void ring_release(struct ring *ring)
{
	if (InterlockedDecrement(&ring->refs) == 0) {
		for (size_t i = 0; i < MAX_CHUNKS; i++) {
			free(ring->chunks[i]);
		}
		if (ring->record) {
			fclose(ring->record);
		}
		free(ring);
	}
}

static void ring_clear(struct ring *ring)
{
	AcquireSRWLockExclusive(&ring->lock);
	memset(ring->tags, 0, sizeof(ring->tags));
	ring->start_frame = ring->end_frame = 0;
	ReleaseSRWLockExclusive(&ring->lock);
}

static bool has_sound(const int16_t *samples, size_t count)
{
	for (size_t i = 0; i < count; i++) {
		if (samples[i]) {
			return true;
		}
	}
	return false;
}

static void ring_write(struct ring *ring, const int16_t *data, UINT32 frames, UINT64 frame)
{
	UINT64 window = (UINT64)window_seconds;
	if (!window || !frames || paused_at) {
		return;
	}
	frame -= (UINT64)paused_frames;

	AcquireSRWLockExclusive(&ring->lock);
	if (!ring->end_frame) {
		ring->start_frame = ring->end_frame = frame;
	}
	if (frame + CONTIGUOUS_FRAMES >= ring->end_frame && frame <= ring->end_frame + CONTIGUOUS_FRAMES) {
		frame = ring->end_frame;
	}
	for (UINT32 done = 0; done < frames;) {
		UINT64 second = (frame + done) / CHUNK_FRAMES;
		UINT32 offset = (UINT32)((frame + done) % CHUNK_FRAMES);
		UINT32 count = min(frames - done, CHUNK_FRAMES - offset);
		size_t slot = (size_t)(second % window);
		const int16_t *run = data + (size_t)done * CHANNELS;
		if (ring->tags[slot] != second + 1 && has_sound(run, (size_t)count * CHANNELS)) {
			if (!ring->chunks[slot]) {
				ring->chunks[slot] = malloc(CHUNK_SAMPLES * sizeof(int16_t));
			}
			if (ring->chunks[slot]) {
				memset(ring->chunks[slot], 0, CHUNK_SAMPLES * sizeof(int16_t));
				ring->tags[slot] = second + 1;
			}
		}
		if (ring->tags[slot] == second + 1) {
			memcpy(ring->chunks[slot] + (size_t)offset * CHANNELS, run, (size_t)count * CHANNELS * sizeof(int16_t));
		}
		done += count;
	}
	if (frame + frames > ring->end_frame) {
		ring->end_frame = frame + frames;
	}
	ReleaseSRWLockExclusive(&ring->lock);
}

static struct ring *ring_freeze(struct ring *ring, UINT64 window)
{
	struct ring *copy = ring_create(ring->pid);
	AcquireSRWLockShared(&ring->lock);
	copy->start_frame = ring->start_frame;
	copy->end_frame = ring->end_frame;
	for (size_t slot = 0; slot < window; slot++) {
		if (ring->tags[slot] && ring->chunks[slot]) {
			copy->chunks[slot] = malloc(CHUNK_SAMPLES * sizeof(int16_t));
			if (copy->chunks[slot]) {
				memcpy(copy->chunks[slot], ring->chunks[slot], CHUNK_SAMPLES * sizeof(int16_t));
				copy->tags[slot] = ring->tags[slot];
			}
		}
	}
	ReleaseSRWLockShared(&ring->lock);
	return copy;
}

static bool ring_has_sound(struct ring *ring, UINT64 window, UINT64 from, UINT64 to)
{
	for (UINT64 second = from / CHUNK_FRAMES; window && from < to && second <= (to - 1) / CHUNK_FRAMES; second++) {
		if (ring->tags[second % window] == second + 1) {
			return true;
		}
	}
	return false;
}

static void write_le(FILE *file, UINT32 value, int bytes)
{
	for (int i = 0; i < bytes; i++) {
		fputc((value >> (8 * i)) & 0xff, file);
	}
}

static bool write_wav(const char *path, struct ring *ring, UINT64 window, UINT64 from, UINT64 to)
{
	FILE *file = os_fopen(path, "wb");
	if (!file) {
		return false;
	}
	UINT32 bytes = (UINT32)(to - from) * CHANNELS * sizeof(int16_t);
	fwrite("RIFF", 1, 4, file);
	write_le(file, 36 + bytes, 4);
	fwrite("WAVEfmt ", 1, 8, file);
	write_le(file, 16, 4);
	write_le(file, 1, 2);
	write_le(file, CHANNELS, 2);
	write_le(file, SAMPLE_RATE, 4);
	write_le(file, SAMPLE_RATE * CHANNELS * sizeof(int16_t), 4);
	write_le(file, CHANNELS * sizeof(int16_t), 2);
	write_le(file, 16, 2);
	fwrite("data", 1, 4, file);
	write_le(file, bytes, 4);

	int16_t *buffer = malloc(CHUNK_SAMPLES * sizeof(int16_t));
	for (UINT64 frame = from; buffer && window && frame < to;) {
		UINT64 second = frame / CHUNK_FRAMES;
		UINT32 offset = (UINT32)(frame % CHUNK_FRAMES);
		UINT32 count = (UINT32)min(to - frame, (UINT64)(CHUNK_FRAMES - offset));
		size_t slot = (size_t)(second % window);
		AcquireSRWLockShared(&ring->lock);
		if (ring->tags[slot] == second + 1) {
			memcpy(buffer, ring->chunks[slot] + (size_t)offset * CHANNELS, (size_t)count * CHANNELS * sizeof(int16_t));
		} else {
			memset(buffer, 0, (size_t)count * CHANNELS * sizeof(int16_t));
		}
		ReleaseSRWLockShared(&ring->lock);
		fwrite(buffer, CHANNELS * sizeof(int16_t), count, file);
		frame += count;
	}
	free(buffer);
	fclose(file);
	return true;
}

static bool write_recent_wav(const char *path, struct ring *ring, UINT64 window, UINT64 *from)
{
	UINT64 window_frames = window * CHUNK_FRAMES;
	UINT64 to = ring->end_frame;
	UINT64 kept = window_frames > CHUNK_FRAMES ? window_frames - CHUNK_FRAMES : 0;
	*from = to - ring->start_frame > kept ? to - kept : ring->start_frame;
	return ring_has_sound(ring, window, *from, to) && write_wav(path, ring, window, *from, to);
}

static void get_temp_dir(char *out, size_t size)
{
	wchar_t temp[MAX_PATH + 1];
	DWORD length = GetTempPathW(MAX_PATH + 1, temp);
	if (!length || length > MAX_PATH || !WideCharToMultiByte(CP_UTF8, 0, temp, -1, out, (int)size, NULL, NULL)) {
		snprintf(out, size, "%s", ".\\");
	}
}

static void record_flush(struct ring *ring, bool final)
{
	UINT64 window = (UINT64)window_seconds;
	int16_t *chunk = window ? malloc(CHUNK_SAMPLES * sizeof(int16_t)) : NULL;
	AcquireSRWLockShared(&ring->lock);
	UINT64 end = ring->end_frame;
	ReleaseSRWLockShared(&ring->lock);
	UINT64 last = !end ? 0 : final ? (end + CHUNK_FRAMES - 1) / CHUNK_FRAMES : end / CHUNK_FRAMES;
	for (UINT64 second = max(ring->record_second, last > window ? last - window : 0); chunk && second < last; second++) {
		size_t slot = (size_t)(second % window);
		bool sound = false;
		AcquireSRWLockShared(&ring->lock);
		if (ring->tags[slot] == second + 1) {
			memcpy(chunk, ring->chunks[slot], CHUNK_SAMPLES * sizeof(int16_t));
			sound = true;
		}
		ReleaseSRWLockShared(&ring->lock);
		if (sound && !ring->record) {
			char path[4200];
			snprintf(path, sizeof(path), "%s/%lu-%u.chunks", record_dir, ring->pid, record_files++);
			ring->record = os_fopen(path, "wb");
			record_failed |= !ring->record;
		}
		if (sound && ring->record &&
		    (fwrite(&second, sizeof(second), 1, ring->record) != 1 || fwrite(chunk, sizeof(int16_t), CHUNK_SAMPLES, ring->record) != CHUNK_SAMPLES)) {
			record_failed = true;
		}
	}
	free(chunk);
	if (last > ring->record_second) {
		ring->record_second = last;
	}
	if (final && ring->record) {
		record_failed |= fclose(ring->record) != 0;
		ring->record = NULL;
	}
}

static HRESULT STDMETHODCALLTYPE activation_query_interface(IActivateAudioInterfaceCompletionHandler *self, REFIID riid, void **out)
{
	if (IsEqualIID(riid, &CLIPX_IID_IUnknown) || IsEqualIID(riid, &CLIPX_IID_IAgileObject) ||
	    IsEqualIID(riid, &CLIPX_IID_IActivateAudioInterfaceCompletionHandler)) {
		IActivateAudioInterfaceCompletionHandler_AddRef(self);
		*out = self;
		return S_OK;
	}
	*out = NULL;
	return E_NOINTERFACE;
}

static ULONG STDMETHODCALLTYPE activation_add_ref(IActivateAudioInterfaceCompletionHandler *self)
{
	return InterlockedIncrement(&((struct activation *)self)->refs);
}

static ULONG STDMETHODCALLTYPE activation_release(IActivateAudioInterfaceCompletionHandler *self)
{
	struct activation *activation = (struct activation *)self;
	LONG refs = InterlockedDecrement(&activation->refs);
	if (refs == 0) {
		if (activation->client) {
			IAudioClient_Release(activation->client);
		}
		CloseHandle(activation->done);
		free(activation);
	}
	return refs;
}

static HRESULT STDMETHODCALLTYPE activation_completed(IActivateAudioInterfaceCompletionHandler *self, IActivateAudioInterfaceAsyncOperation *operation)
{
	struct activation *activation = (struct activation *)self;
	HRESULT result = E_FAIL;
	IUnknown *unknown = NULL;
	if (SUCCEEDED(IActivateAudioInterfaceAsyncOperation_GetActivateResult(operation, &result, &unknown)) && SUCCEEDED(result) && unknown) {
		IUnknown_QueryInterface(unknown, &CLIPX_IID_IAudioClient, (void **)&activation->client);
	}
	if (unknown) {
		IUnknown_Release(unknown);
	}
	SetEvent(activation->done);
	return S_OK;
}

static IActivateAudioInterfaceCompletionHandlerVtbl activation_vtbl = {
	activation_query_interface,
	activation_add_ref,
	activation_release,
	activation_completed,
};

static IAudioClient *activate_process_loopback(DWORD pid, HANDLE stop)
{
	struct activation *activation = calloc(1, sizeof(*activation));
	activation->iface.lpVtbl = &activation_vtbl;
	activation->refs = 1;
	activation->done = CreateEvent(NULL, TRUE, FALSE, NULL);

	struct loopback_params params = {1, pid, 0};
	PROPVARIANT variant = {0};
	variant.vt = VT_BLOB;
	variant.blob.cbSize = sizeof(params);
	variant.blob.pBlobData = (BYTE *)&params;

	IAudioClient *client = NULL;
	IActivateAudioInterfaceAsyncOperation *operation = NULL;
	HANDLE events[] = {activation->done, stop};
	if (SUCCEEDED(ActivateAudioInterfaceAsync(L"VAD\\Process_Loopback", &CLIPX_IID_IAudioClient, &variant, &activation->iface, &operation)) &&
	    WaitForMultipleObjects(2, events, FALSE, 5000) == WAIT_OBJECT_0) {
		client = activation->client;
		activation->client = NULL;
	}
	if (operation) {
		IActivateAudioInterfaceAsyncOperation_Release(operation);
	}
	activation_release(&activation->iface);
	return client;
}

static void capture_packets(struct capture *capture, IAudioCaptureClient *capture_client, HANDLE ready)
{
	int16_t *samples = NULL;
	UINT32 sample_frames = 0;
	HANDLE events[] = {capture->stop, ready};
	HRESULT result = S_OK;

	while (SUCCEEDED(result) && WaitForMultipleObjects(2, events, FALSE, 1000) != WAIT_OBJECT_0) {
		UINT32 frames = 0;
		while (SUCCEEDED(result = IAudioCaptureClient_GetNextPacketSize(capture_client, &frames)) && frames > 0) {
			BYTE *data = NULL;
			DWORD flags = 0;
			UINT64 qpc = 0;
			if (FAILED(result = IAudioCaptureClient_GetBuffer(capture_client, &data, &frames, &flags, NULL, &qpc))) {
				break;
			}
			if (frames > sample_frames) {
				free(samples);
				samples = malloc((size_t)frames * CHANNELS * sizeof(int16_t));
				sample_frames = samples ? frames : 0;
			}
			if (samples) {
				const float *input = (const float *)data;
				for (size_t i = 0; i < (size_t)frames * CHANNELS; i++) {
					float sample = (flags & AUDCLNT_BUFFERFLAGS_SILENT) ? 0.0f : input[i] * 32767.0f;
					samples[i] = (int16_t)(sample > 32767.0f ? 32767.0f : sample < -32768.0f ? -32768.0f : sample);
				}
				ring_write(capture->ring, samples, frames, to_frame(qpc, TICKS_PER_SECOND));
			}
			IAudioCaptureClient_ReleaseBuffer(capture_client, frames);
		}
	}
	free(samples);
}

static bool capture_once(struct capture *capture)
{
	IAudioClient *client = activate_process_loopback(capture->pid, capture->stop);
	IAudioCaptureClient *capture_client = NULL;
	HANDLE ready = CreateEvent(NULL, FALSE, FALSE, NULL);
	WAVEFORMATEX format = {WAVE_FORMAT_IEEE_FLOAT, CHANNELS, SAMPLE_RATE, SAMPLE_RATE * BYTES_PER_FRAME, BYTES_PER_FRAME, 32, 0};
	DWORD flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
		      AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;

	bool started = client && SUCCEEDED(IAudioClient_Initialize(client, AUDCLNT_SHAREMODE_SHARED, flags, 2000000, 0, &format, NULL)) &&
		       SUCCEEDED(IAudioClient_SetEventHandle(client, ready)) &&
		       SUCCEEDED(IAudioClient_GetService(client, &CLIPX_IID_IAudioCaptureClient, (void **)&capture_client)) &&
		       SUCCEEDED(IAudioClient_Start(client));
	if (started) {
		blog(LOG_INFO, "[clipx-process-audio] Capturing process %lu", capture->pid);
		capture_packets(capture, capture_client, ready);
		IAudioClient_Stop(client);
	}

	if (capture_client) {
		IAudioCaptureClient_Release(capture_client);
	}
	if (client) {
		IAudioClient_Release(client);
	}
	CloseHandle(ready);
	return started;
}

static DWORD WINAPI capture_thread(void *data)
{
	struct capture *capture = data;
	bool warned = false;
	CoInitializeEx(NULL, COINIT_MULTITHREADED);
	do {
		if (capture_once(capture)) {
			warned = false;
		} else if (!warned) {
			blog(LOG_WARNING, "[clipx-process-audio] Failed to capture process %lu, retrying", capture->pid);
			warned = true;
		}
	} while (WaitForSingleObject(capture->stop, 1000) == WAIT_TIMEOUT);
	CoUninitialize();
	return 0;
}

static void stop_capture(struct capture *capture)
{
	if (capture->thread) {
		SetEvent(capture->stop);
		WaitForSingleObject(capture->thread, INFINITE);
		CloseHandle(capture->thread);
		capture->thread = NULL;
	}
}

static void start_capture(struct capture *capture, DWORD pid)
{
	stop_capture(capture);
	capture->pid = pid;
	if (pid) {
		ResetEvent(capture->stop);
		capture->thread = CreateThread(NULL, 0, capture_thread, capture, 0, NULL);
	}
}

static const char *get_name(void *type_data)
{
	UNUSED_PARAMETER(type_data);
	return "ClipX Process Audio";
}

static void update(void *data, obs_data_t *settings)
{
	struct capture *capture = data;
	DWORD pid = (DWORD)obs_data_get_int(settings, "pid");
	if (pid != capture->pid) {
		start_capture(capture, pid);
	}
}

static void *create(obs_data_t *settings, obs_source_t *source)
{
	struct capture *capture = calloc(1, sizeof(*capture));
	capture->source = source;
	capture->stop = CreateEvent(NULL, TRUE, FALSE, NULL);
	capture->ring = ring_create((DWORD)obs_data_get_int(settings, "pid"));
	AcquireSRWLockExclusive(&captures_lock);
	capture->next = captures;
	captures = capture;
	if (recording) {
		capture->ring->record_second = record_first_second;
	}
	ReleaseSRWLockExclusive(&captures_lock);
	update(capture, settings);
	return capture;
}

static void prune_retired(void)
{
	UINT64 oldest = media_now_frame() - (UINT64)window_seconds * CHUNK_FRAMES;
	size_t kept = 0;
	for (size_t i = 0; i < retired_count; i++) {
		if (retired[i]->end_frame > oldest) {
			retired[kept++] = retired[i];
		} else {
			ring_release(retired[i]);
		}
	}
	retired_count = kept;
}

static void destroy(void *data)
{
	struct capture *capture = data;
	stop_capture(capture);
	AcquireSRWLockExclusive(&captures_lock);
	for (struct capture **link = &captures; *link; link = &(*link)->next) {
		if (*link == capture) {
			*link = capture->next;
			break;
		}
	}
	if (recording) {
		record_flush(capture->ring, true);
	}
	prune_retired();
	struct ring **grown = realloc(retired, (retired_count + 1) * sizeof(*retired));
	if (grown) {
		retired = grown;
		retired[retired_count++] = capture->ring;
	} else {
		ring_release(capture->ring);
	}
	ReleaseSRWLockExclusive(&captures_lock);
	CloseHandle(capture->stop);
	free(capture);
}

static struct obs_source_info process_audio_capture = {
	.id = "clipx_process_audio_capture",
	.type = OBS_SOURCE_TYPE_INPUT,
	.output_flags = OBS_SOURCE_AUDIO | OBS_SOURCE_DO_NOT_DUPLICATE,
	.get_name = get_name,
	.create = create,
	.destroy = destroy,
	.update = update,
	.icon_type = OBS_ICON_TYPE_PROCESS_AUDIO_OUTPUT,
};

#define MAX_ENDPOINTS 32

static obs_websocket_vendor vendor = NULL;
static HANDLE watch_stop = NULL;
static HANDLE devices_changed = NULL;
static HANDLE watch_thread = NULL;

static ULONG STDMETHODCALLTYPE static_add_ref(void *self)
{
	UNUSED_PARAMETER(self);
	return 1;
}

static ULONG STDMETHODCALLTYPE static_release(void *self)
{
	UNUSED_PARAMETER(self);
	return 1;
}

static HRESULT STDMETHODCALLTYPE session_query_interface(IAudioSessionNotification *self, REFIID riid, void **out)
{
	if (IsEqualIID(riid, &CLIPX_IID_IUnknown) || IsEqualIID(riid, &CLIPX_IID_IAudioSessionNotification)) {
		*out = self;
		return S_OK;
	}
	*out = NULL;
	return E_NOINTERFACE;
}

static HRESULT STDMETHODCALLTYPE session_created(IAudioSessionNotification *self, IAudioSessionControl *session)
{
	UNUSED_PARAMETER(self);
	IAudioSessionControl2 *control = NULL;
	DWORD pid = 0;
	if (SUCCEEDED(IAudioSessionControl_QueryInterface(session, &CLIPX_IID_IAudioSessionControl2, (void **)&control))) {
		IAudioSessionControl2_GetProcessId(control, &pid);
		IAudioSessionControl2_Release(control);
	}
	obs_data_t *data = obs_data_create();
	obs_data_set_int(data, "pid", pid);
	obs_websocket_vendor_emit_event(vendor, "AudioSessionCreated", data);
	obs_data_release(data);
	return S_OK;
}

static IAudioSessionNotificationVtbl session_vtbl = {
	session_query_interface,
	(ULONG(STDMETHODCALLTYPE *)(IAudioSessionNotification *))static_add_ref,
	(ULONG(STDMETHODCALLTYPE *)(IAudioSessionNotification *))static_release,
	session_created,
};
static IAudioSessionNotification session_watch = {&session_vtbl};

static HRESULT STDMETHODCALLTYPE device_query_interface(IMMNotificationClient *self, REFIID riid, void **out)
{
	if (IsEqualIID(riid, &CLIPX_IID_IUnknown) || IsEqualIID(riid, &CLIPX_IID_IMMNotificationClient)) {
		*out = self;
		return S_OK;
	}
	*out = NULL;
	return E_NOINTERFACE;
}

static HRESULT STDMETHODCALLTYPE device_state_changed(IMMNotificationClient *self, LPCWSTR id, DWORD state)
{
	UNUSED_PARAMETER(self);
	UNUSED_PARAMETER(id);
	UNUSED_PARAMETER(state);
	SetEvent(devices_changed);
	return S_OK;
}

static HRESULT STDMETHODCALLTYPE device_added(IMMNotificationClient *self, LPCWSTR id)
{
	UNUSED_PARAMETER(self);
	UNUSED_PARAMETER(id);
	SetEvent(devices_changed);
	return S_OK;
}

static HRESULT STDMETHODCALLTYPE default_device_changed(IMMNotificationClient *self, EDataFlow flow, ERole role, LPCWSTR id)
{
	UNUSED_PARAMETER(self);
	UNUSED_PARAMETER(flow);
	UNUSED_PARAMETER(role);
	UNUSED_PARAMETER(id);
	return S_OK;
}

static HRESULT STDMETHODCALLTYPE device_property_changed(IMMNotificationClient *self, LPCWSTR id, const PROPERTYKEY key)
{
	UNUSED_PARAMETER(self);
	UNUSED_PARAMETER(id);
	UNUSED_PARAMETER(key);
	return S_OK;
}

static IMMNotificationClientVtbl device_vtbl = {
	device_query_interface,
	(ULONG(STDMETHODCALLTYPE *)(IMMNotificationClient *))static_add_ref,
	(ULONG(STDMETHODCALLTYPE *)(IMMNotificationClient *))static_release,
	device_state_changed,
	device_added,
	device_added,
	default_device_changed,
	device_property_changed,
};
static IMMNotificationClient device_watch = {&device_vtbl};

static void unwatch_sessions(IAudioSessionManager2 **managers, UINT *count)
{
	for (UINT i = 0; i < *count; i++) {
		IAudioSessionManager2_UnregisterSessionNotification(managers[i], &session_watch);
		IAudioSessionManager2_Release(managers[i]);
	}
	*count = 0;
}

static void watch_sessions(IMMDeviceEnumerator *enumerator, IAudioSessionManager2 **managers, UINT *count)
{
	IMMDeviceCollection *devices = NULL;
	UINT total = 0;
	if (FAILED(IMMDeviceEnumerator_EnumAudioEndpoints(enumerator, eRender, DEVICE_STATE_ACTIVE, &devices)) ||
	    FAILED(IMMDeviceCollection_GetCount(devices, &total))) {
		total = 0;
	}
	for (UINT i = 0; i < total && *count < MAX_ENDPOINTS; i++) {
		IMMDevice *device = NULL;
		IAudioSessionManager2 *manager = NULL;
		IAudioSessionEnumerator *sessions = NULL;
		int existing = 0;
		if (SUCCEEDED(IMMDeviceCollection_Item(devices, i, &device)) &&
		    SUCCEEDED(IMMDevice_Activate(device, &CLIPX_IID_IAudioSessionManager2, CLSCTX_ALL, NULL, (void **)&manager)) &&
		    SUCCEEDED(IAudioSessionManager2_GetSessionEnumerator(manager, &sessions)) &&
		    SUCCEEDED(IAudioSessionManager2_RegisterSessionNotification(manager, &session_watch))) {
			IAudioSessionEnumerator_GetCount(sessions, &existing);
			managers[(*count)++] = manager;
			manager = NULL;
		}
		if (sessions) {
			IAudioSessionEnumerator_Release(sessions);
		}
		if (manager) {
			IAudioSessionManager2_Release(manager);
		}
		if (device) {
			IMMDevice_Release(device);
		}
	}
	if (devices) {
		IMMDeviceCollection_Release(devices);
	}
}

static DWORD WINAPI watch_thread_main(void *data)
{
	UNUSED_PARAMETER(data);
	CoInitializeEx(NULL, COINIT_MULTITHREADED);
	IMMDeviceEnumerator *enumerator = NULL;
	IAudioSessionManager2 *managers[MAX_ENDPOINTS];
	UINT count = 0;
	if (SUCCEEDED(CoCreateInstance(&CLIPX_CLSID_MMDeviceEnumerator, NULL, CLSCTX_ALL, &CLIPX_IID_IMMDeviceEnumerator, (void **)&enumerator))) {
		IMMDeviceEnumerator_RegisterEndpointNotificationCallback(enumerator, &device_watch);
		HANDLE events[] = {watch_stop, devices_changed};
		watch_sessions(enumerator, managers, &count);
		while (WaitForMultipleObjects(2, events, FALSE, INFINITE) == WAIT_OBJECT_0 + 1) {
			unwatch_sessions(managers, &count);
			watch_sessions(enumerator, managers, &count);
			obs_data_t *data = obs_data_create();
			obs_websocket_vendor_emit_event(vendor, "AudioDevicesChanged", data);
			obs_data_release(data);
		}
		unwatch_sessions(managers, &count);
		IMMDeviceEnumerator_UnregisterEndpointNotificationCallback(enumerator, &device_watch);
		IMMDeviceEnumerator_Release(enumerator);
	}
	CoUninitialize();
	return 0;
}

struct save_job {
	char *replay;
	UINT64 saved_frame;
	UINT64 window;
	struct ring *mix;
	struct ring **rings;
	size_t count;
};

static SRWLOCK snapshot_lock = SRWLOCK_INIT;
static struct save_job *snapshot = NULL;

static void free_job(struct save_job *job)
{
	if (!job) {
		return;
	}
	for (size_t i = 0; i < job->count; i++) {
		ring_release(job->rings[i]);
	}
	ring_release(job->mix);
	free(job->rings);
	bfree(job->replay);
	free(job);
}

static struct save_job *take_snapshot(void)
{
	struct save_job *job = calloc(1, sizeof(*job));
	job->saved_frame = media_now_frame();
	job->window = (UINT64)window_seconds;
	job->mix = ring_freeze(mix_ring, job->window);
	AcquireSRWLockExclusive(&captures_lock);
	prune_retired();
	size_t total = retired_count;
	for (struct capture *capture = captures; capture; capture = capture->next) {
		total++;
	}
	job->rings = calloc(total ? total : 1, sizeof(*job->rings));
	for (size_t i = 0; i < retired_count; i++) {
		job->rings[job->count++] = ring_freeze(retired[i], job->window);
	}
	for (struct capture *capture = captures; capture; capture = capture->next) {
		job->rings[job->count++] = ring_freeze(capture->ring, job->window);
	}
	ReleaseSRWLockExclusive(&captures_lock);
	return job;
}

static void on_snapshot_request(obs_data_t *request, obs_data_t *response, void *data)
{
	UNUSED_PARAMETER(request);
	UNUSED_PARAMETER(response);
	UNUSED_PARAMETER(data);
	struct save_job *job = take_snapshot();
	AcquireSRWLockExclusive(&snapshot_lock);
	struct save_job *old = snapshot;
	snapshot = job;
	ReleaseSRWLockExclusive(&snapshot_lock);
	free_job(old);
}

static DWORD WINAPI save_thread(void *data)
{
	struct save_job *job = data;
	char temp_utf8[MAX_PATH * 4], dir[4096], path[4200];
	get_temp_dir(temp_utf8, sizeof(temp_utf8));
	snprintf(dir, sizeof(dir), "%sclipx-app-audio-%llu", temp_utf8, job->saved_frame);
	os_mkdir(dir);
	snprintf(path, sizeof(path), "%s/index.json", dir);
	FILE *index = os_fopen(path, "wb");
	if (index) {
		size_t written = 0;
		fprintf(index, "{\"sampleRate\":%d,\"savedFrame\":%llu,\"captures\":[", SAMPLE_RATE, job->saved_frame);
		for (size_t i = 0; i <= job->count; i++) {
			struct ring *ring = i < job->count ? job->rings[i] : job->mix;
			UINT64 from = 0;

			if (i < job->count) {
				snprintf(path, sizeof(path), "%s/%lu-%zu.wav", dir, ring->pid, i);
				if (write_recent_wav(path, ring, job->window, &from)) {
					fprintf(index, "%s{\"pid\":%lu,\"file\":\"%lu-%zu.wav\",\"startFrame\":%llu}", written++ ? "," : "", ring->pid,
						ring->pid, i, from);
				}
			} else {
				snprintf(path, sizeof(path), "%s/mix.wav", dir);
				if (write_recent_wav(path, ring, job->window, &from)) {
					fprintf(index, "],\"mix\":{\"file\":\"mix.wav\",\"startFrame\":%llu}}\n", from);
				} else {
					fprintf(index, "],\"mix\":null}\n");
				}
			}
		}
		fclose(index);
	}

	obs_data_t *event = obs_data_create();
	obs_data_set_string(event, "replayPath", job->replay);
	obs_data_set_string(event, "dir", dir);
	obs_websocket_vendor_emit_event(vendor, "AudioSaved", event);
	obs_data_release(event);
	blog(LOG_INFO, "[clipx-process-audio] Saved the app audio for %s", job->replay);
	free_job(job);
	return 0;
}

static void save_audio(void)
{
	char *replay = obs_frontend_get_last_replay();
	if (!replay || !vendor) {
		bfree(replay);
		return;
	}

	AcquireSRWLockExclusive(&snapshot_lock);
	struct save_job *job = snapshot;
	snapshot = NULL;
	ReleaseSRWLockExclusive(&snapshot_lock);
	if (!job) {
		job = take_snapshot();
	}
	job->replay = replay;

	HANDLE thread = CreateThread(NULL, 0, save_thread, job, 0, NULL);
	if (thread) {
		CloseHandle(thread);
	} else {
		free_job(job);
	}
}

static DWORD WINAPI record_thread_main(void *data)
{
	UNUSED_PARAMETER(data);
	while (WaitForSingleObject(record_stop, 1000) == WAIT_TIMEOUT) {
		AcquireSRWLockExclusive(&captures_lock);
		for (struct capture *capture = captures; capture; capture = capture->next) {
			record_flush(capture->ring, false);
		}
		ReleaseSRWLockExclusive(&captures_lock);
	}
	return 0;
}

static void stop_record_thread(void)
{
	if (record_thread) {
		SetEvent(record_stop);
		WaitForSingleObject(record_thread, INFINITE);
		CloseHandle(record_thread);
		CloseHandle(record_stop);
		record_thread = record_stop = NULL;
	}
}

static void on_start_recording_request(obs_data_t *request, obs_data_t *response, void *data)
{
	UNUSED_PARAMETER(request);
	UNUSED_PARAMETER(data);
	AcquireSRWLockExclusive(&record_lock);
	AcquireSRWLockExclusive(&captures_lock);
	if (!recording) {
		char temp[MAX_PATH * 4];
		UINT64 now = media_now_frame();
		get_temp_dir(temp, sizeof(temp));
		snprintf(record_dir, sizeof(record_dir), "%sclipx-app-audio-rec-%llu", temp, now);
		os_mkdir(record_dir);
		record_first_second = now / CHUNK_FRAMES - RECORD_LEAD_SECONDS;
		record_files = 0;
		record_failed = false;
		for (struct capture *capture = captures; capture; capture = capture->next) {
			capture->ring->record_second = record_first_second;
		}
		recording = true;
		record_stop = CreateEvent(NULL, TRUE, FALSE, NULL);
		record_thread = CreateThread(NULL, 0, record_thread_main, NULL, 0, NULL);
	}
	ReleaseSRWLockExclusive(&captures_lock);
	obs_data_set_string(response, "dir", record_dir);
	ReleaseSRWLockExclusive(&record_lock);
}

static void on_stop_recording_request(obs_data_t *request, obs_data_t *response, void *data)
{
	UNUSED_PARAMETER(request);
	UNUSED_PARAMETER(data);
	AcquireSRWLockExclusive(&record_lock);
	if (recording) {
		stop_record_thread();
		AcquireSRWLockExclusive(&captures_lock);
		for (struct capture *capture = captures; capture; capture = capture->next) {
			record_flush(capture->ring, true);
		}
		recording = false;
		ReleaseSRWLockExclusive(&captures_lock);

		UINT64 window = (UINT64)window_seconds;
		UINT64 from = 0;
		char path[4200];
		struct ring *mix = ring_freeze(mix_ring, window);
		snprintf(path, sizeof(path), "%s/mix.wav", record_dir);
		bool has_mix = write_recent_wav(path, mix, window, &from);
		ring_release(mix);

		snprintf(path, sizeof(path), "%s/index.json", record_dir);
		FILE *index = os_fopen(path, "wb");
		record_failed |= !index;
		if (index) {
			if (has_mix) {
				fprintf(index, "{\"sampleRate\":%d,\"mix\":{\"file\":\"mix.wav\",\"startFrame\":%llu}}\n", SAMPLE_RATE, from);
			} else {
				fprintf(index, "{\"sampleRate\":%d,\"mix\":null}\n", SAMPLE_RATE);
			}
			fclose(index);
		}
		obs_data_set_string(response, "dir", record_dir);
		obs_data_set_bool(response, "failed", record_failed);
		blog(record_failed ? LOG_WARNING : LOG_INFO, "[clipx-process-audio] Saved the app audio for a recording%s",
		     record_failed ? ", but some of it couldn't be written" : "");
	}
	ReleaseSRWLockExclusive(&record_lock);
}

static void start_buffering(void)
{
	obs_output_t *output = obs_frontend_get_replay_buffer_output();
	obs_data_t *settings = output ? obs_output_get_settings(output) : NULL;
	LONG seconds = settings ? (LONG)obs_data_get_int(settings, "max_time_sec") + WINDOW_MARGIN_SECONDS : 0;
	obs_data_release(settings);
	obs_output_release(output);

	AcquireSRWLockExclusive(&captures_lock);
	InterlockedExchange(&window_seconds, min(seconds, MAX_CHUNKS));
	ring_clear(mix_ring);
	for (struct capture *capture = captures; capture; capture = capture->next) {
		ring_clear(capture->ring);
	}
	for (size_t i = 0; i < retired_count; i++) {
		ring_release(retired[i]);
	}
	retired_count = 0;
	ReleaseSRWLockExclusive(&captures_lock);
}

static void on_frontend_event(enum obs_frontend_event event, void *data)
{
	UNUSED_PARAMETER(data);
	if (event == OBS_FRONTEND_EVENT_REPLAY_BUFFER_STARTED) {
		start_buffering();
	} else if (event == OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED) {
		save_audio();
	} else if (event == OBS_FRONTEND_EVENT_RECORDING_PAUSED) {
		InterlockedExchange64(&paused_at, (LONG64)now_frame());
	} else if ((event == OBS_FRONTEND_EVENT_RECORDING_UNPAUSED || event == OBS_FRONTEND_EVENT_RECORDING_STOPPED) && paused_at) {
		InterlockedExchangeAdd64(&paused_frames, (LONG64)now_frame() - paused_at);
		InterlockedExchange64(&paused_at, 0);
	}
}

static void on_mix_audio(void *param, size_t mix_idx, struct audio_data *data)
{
	UNUSED_PARAMETER(param);
	UNUSED_PARAMETER(mix_idx);
	if (!captures) {
		return;
	}
	ring_write(mix_ring, (const int16_t *)data->data[0], data->frames, to_frame(data->timestamp, NS_PER_SECOND));
}

static const struct audio_convert_info mix_format = {SAMPLE_RATE, AUDIO_FORMAT_16BIT, SPEAKERS_STEREO, false};

bool obs_module_load(void)
{
	mix_ring = ring_create(0);
	obs_register_source(&process_audio_capture);
	obs_frontend_add_event_callback(on_frontend_event, NULL);
	obs_add_raw_audio_callback(0, &mix_format, on_mix_audio, NULL);
	return true;
}

void obs_module_post_load(void)
{
	vendor = obs_websocket_register_vendor("clipx-process-audio");
	if (!vendor) {
		blog(LOG_WARNING, "[clipx-process-audio] obs-websocket isn't loaded, so new audio sessions won't be reported");
		return;
	}
	obs_websocket_vendor_register_request(vendor, "SnapshotAudio", on_snapshot_request, NULL);
	obs_websocket_vendor_register_request(vendor, "StartRecordingAudio", on_start_recording_request, NULL);
	obs_websocket_vendor_register_request(vendor, "StopRecordingAudio", on_stop_recording_request, NULL);
	watch_stop = CreateEvent(NULL, TRUE, FALSE, NULL);
	devices_changed = CreateEvent(NULL, FALSE, FALSE, NULL);
	watch_thread = CreateThread(NULL, 0, watch_thread_main, NULL, 0, NULL);
}

void obs_module_unload(void)
{
	obs_remove_raw_audio_callback(0, on_mix_audio, NULL);
	obs_frontend_remove_event_callback(on_frontend_event, NULL);
	free_job(snapshot);
	snapshot = NULL;
	stop_record_thread();
	if (watch_thread) {
		SetEvent(watch_stop);
		WaitForSingleObject(watch_thread, INFINITE);
		CloseHandle(watch_thread);
		CloseHandle(watch_stop);
		CloseHandle(devices_changed);
	}
}
