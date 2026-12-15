#define COBJMACROS
#include <obs-module.h>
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

bool obs_module_load(void)
{
	obs_register_source(&process_audio_capture);
	return true;
}

void obs_module_post_load(void)
{
	vendor = obs_websocket_register_vendor("clipx-process-audio");
	if (!vendor) {
		blog(LOG_WARNING, "[clipx-process-audio] obs-websocket isn't loaded, so new audio sessions won't be reported");
		return;
	}
	watch_stop = CreateEvent(NULL, TRUE, FALSE, NULL);
	devices_changed = CreateEvent(NULL, FALSE, FALSE, NULL);
	watch_thread = CreateThread(NULL, 0, watch_thread_main, NULL, 0, NULL);
}

void obs_module_unload(void)
{
	if (watch_thread) {
		SetEvent(watch_stop);
		WaitForSingleObject(watch_thread, INFINITE);
		CloseHandle(watch_thread);
		CloseHandle(watch_stop);
		CloseHandle(devices_changed);
	}
}
