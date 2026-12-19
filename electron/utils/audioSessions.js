import koffi from "koffi";

const COINIT_APARTMENTTHREADED = 0x2;
const CLSCTX_ALL = 0x17;
const RENDER = 0;
const CAPTURE = 1;
const DEVICE_STATE_ACTIVE = 0x1;
const RELEASE = 2;
const STGM_READ = 0;
const VT_LPWSTR = 31;
let api = null;

function getApi() {
  if (api) {
    return api;
  }

  const ole32 = koffi.load("ole32.dll");
  koffi.struct("GUID", { data1: "uint32", data2: "uint16", data3: "uint16", data4: koffi.array("uint8", 8) });
  koffi.struct("PROPERTYKEY", { fmtid: "GUID", pid: "uint32" });
  koffi.struct("PROPVARIANT", { vt: "uint16", reserved: koffi.array("uint16", 3), value: "void *", extra: "void *" });
  const CLSIDFromString = ole32.func("int CLSIDFromString(str16 text, _Out_ GUID *guid)");
  const toGuid = (text) => {
    const guid = {};
    CLSIDFromString(text, guid);
    return guid;
  };

  api = {
    CoInitializeEx: ole32.func("int CoInitializeEx(void *reserved, uint32 flags)"),
    CoUninitialize: ole32.func("void CoUninitialize()"),
    CoTaskMemFree: ole32.func("void CoTaskMemFree(void *memory)"),
    CoCreateInstance: ole32.func("int CoCreateInstance(GUID *clsid, void *outer, uint32 context, GUID *iid, _Out_ void **object)"),
    CLSID_MMDeviceEnumerator: toGuid("{BCDE0395-E52F-467C-8E3D-C4579291692E}"),
    IID_IMMDeviceEnumerator: toGuid("{A95664D2-9614-4F35-A746-DE8DB63617E6}"),
    IID_IAudioSessionManager2: toGuid("{77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F}"),
    IID_IAudioSessionControl2: toGuid("{BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D}"),
    PKEY_Device_FriendlyName: { fmtid: toGuid("{A45C254E-DF1C-4EFD-8020-67D146A850E0}"), pid: 14 },
    Release: koffi.proto("uint32 ComRelease(void *self)"),
    QueryInterface: koffi.proto("int ComQueryInterface(void *self, GUID *iid, _Out_ void **object)"),
    EnumAudioEndpoints: koffi.proto("int ComEnumAudioEndpoints(void *self, int flow, uint32 mask, _Out_ void **devices)"),
    GetCount: koffi.proto("int ComGetCount(void *self, _Out_ uint32 *count)"),
    GetItem: koffi.proto("int ComGetItem(void *self, uint32 index, _Out_ void **item)"),
    Activate: koffi.proto("int ComActivate(void *self, GUID *iid, uint32 context, void *params, _Out_ void **object)"),
    GetObject: koffi.proto("int ComGetObject(void *self, _Out_ void **object)"),
    GetProcessId: koffi.proto("int ComGetProcessId(void *self, _Out_ uint32 *pid)"),
    GetId: koffi.proto("int ComGetId(void *self, _Out_ void **id)"),
    OpenPropertyStore: koffi.proto("int ComOpenPropertyStore(void *self, uint32 access, _Out_ void **store)"),
    GetValue: koffi.proto("int ComGetValue(void *self, PROPERTYKEY *key, _Out_ PROPVARIANT *value)"),
  };
  return api;
}

function callMethod(object, index, proto, ...args) {
  const vtable = koffi.decode(object, "void *");
  return koffi.call(koffi.decode(vtable, index * koffi.sizeof("void *"), "void *"), proto, object, ...args);
}

function takeString(pointer) {
  if (!pointer) {
    return "";
  }
  const text = koffi.decode(pointer, "char16_t", -1);
  getApi().CoTaskMemFree(pointer);
  return text;
}

function forEachAudioDevice(flow, visit) {
  const { CoInitializeEx, CoUninitialize, CoCreateInstance, Release, ...com } = getApi();
  const initialized = CoInitializeEx(null, COINIT_APARTMENTTHREADED);
  const objects = [];
  const get = (call) => {
    const out = [null];
    if (call(out) < 0 || !out[0]) {
      return null;
    }
    objects.push(out[0]);
    return out[0];
  };
  const count = (object) => {
    const out = [0];
    return callMethod(object, 3, com.GetCount, out) < 0 ? 0 : out[0];
  };

  try {
    const enumerator = get((out) => CoCreateInstance(com.CLSID_MMDeviceEnumerator, null, CLSCTX_ALL, com.IID_IMMDeviceEnumerator, out));
    const devices = enumerator && get((out) => callMethod(enumerator, 3, com.EnumAudioEndpoints, flow, DEVICE_STATE_ACTIVE, out));
    for (let d = 0; devices && d < count(devices); d++) {
      const device = get((out) => callMethod(devices, 4, com.GetItem, d, out));
      if (device) {
        visit(device, { com, get, count });
      }
    }
  } finally {
    objects.reverse().forEach((object) => callMethod(object, RELEASE, Release));
    if (initialized >= 0) {
      CoUninitialize();
    }
  }
}

export function listAudioSessionPids() {
  const pids = new Set();
  forEachAudioDevice(RENDER, (device, { com, get, count }) => {
    const manager = get((out) => callMethod(device, 3, com.Activate, com.IID_IAudioSessionManager2, CLSCTX_ALL, null, out));
    const sessions = manager && get((out) => callMethod(manager, 5, com.GetObject, out));
    for (let s = 0; sessions && s < count(sessions); s++) {
      const session = get((out) => callMethod(sessions, 4, com.GetItem, s, out));
      const control = session && get((out) => callMethod(session, 0, com.QueryInterface, com.IID_IAudioSessionControl2, out));
      const pid = [0];
      if (control && callMethod(control, 14, com.GetProcessId, pid) >= 0 && pid[0]) {
        pids.add(pid[0]);
      }
    }
  });
  return [...pids];
}

export function listMicrophones() {
  const microphones = [];
  forEachAudioDevice(CAPTURE, (device, { com, get }) => {
    const idOut = [null];
    const id = callMethod(device, 5, com.GetId, idOut) >= 0 ? takeString(idOut[0]) : "";
    const store = get((out) => callMethod(device, 4, com.OpenPropertyStore, STGM_READ, out));
    const value = {};
    const named = store && callMethod(store, 5, com.GetValue, com.PKEY_Device_FriendlyName, value) >= 0 && value.vt === VT_LPWSTR;
    const name = named ? takeString(value.value) : "";
    if (id) {
      microphones.push({ id, name: name || "Microphone" });
    }
  });
  return microphones;
}
