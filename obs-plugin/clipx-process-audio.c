#define COBJMACROS
#include <obs-module.h>
#include <windows.h>
#include <audioclient.h>
#include <mmdeviceapi.h>

static const GUID CLIPX_IID_IUnknown = {0x00000000, 0x0000, 0x0000, {0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}};
static const GUID CLIPX_IID_IAgileObject = {0x94ea2b94, 0xe9cc, 0x49e0, {0xc0, 0xff, 0xee, 0x64, 0xca, 0x8f, 0x5b, 0x90}};
static const GUID CLIPX_IID_IActivateAudioInterfaceCompletionHandler = {0x41d949ab, 0x9862, 0x444a, {0x80, 0xf6, 0xc2, 0x61, 0x33, 0x4d, 0xa5, 0xeb}};
static const GUID CLIPX_IID_IAudioClient = {0x1cb9ad4c, 0xdbfa, 0x4c32, {0xb1, 0x78, 0xc2, 0xf5, 0x68, 0xa7, 0x03, 0xb2}};
static const GUID CLIPX_IID_IAudioCaptureClient = {0xc8adbd64, 0xe71e, 0x48a0, {0xa4, 0xde, 0x18, 0x5c, 0x39, 0x5c, 0xd3, 0x17}};

OBS_DECLARE_MODULE()

#define SAMPLE_RATE 48000
#define CHANNELS 2
#define BYTES_PER_FRAME (CHANNELS * sizeof(float))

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

struct capture {
	obs_source_t *source;
	DWORD pid;
	HANDLE stop;
	HANDLE thread;
};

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
	float *silence = NULL;
	UINT32 silence_frames = 0;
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
			if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
				if (frames > silence_frames) {
					free(silence);
					silence = calloc(frames, BYTES_PER_FRAME);
					silence_frames = frames;
				}
				data = (BYTE *)silence;
			}
			struct obs_source_audio audio = {
				.data = {data},
				.frames = frames,
				.speakers = SPEAKERS_STEREO,
				.format = AUDIO_FORMAT_FLOAT,
				.samples_per_sec = SAMPLE_RATE,
				.timestamp = qpc * 100,
			};
			obs_source_output_audio(capture->source, &audio);
			IAudioCaptureClient_ReleaseBuffer(capture_client, frames);
		}
	}
	free(silence);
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
	update(capture, settings);
	return capture;
}

static void destroy(void *data)
{
	struct capture *capture = data;
	stop_capture(capture);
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

bool obs_module_load(void)
{
	obs_register_source(&process_audio_capture);
	return true;
}
