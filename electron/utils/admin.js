import koffi from "koffi";

const TOKEN_QUERY = 0x8;
const TOKEN_ELEVATION_TYPE = 18;
const TOKEN_ELEVATION_TYPE_LIMITED = 3;
const SW_SHOWNORMAL = 1;
let api = null;

function getApi() {
  if (api) {
    return api;
  }

  const shell32 = koffi.load("shell32.dll");
  const advapi32 = koffi.load("advapi32.dll");
  const kernel32 = koffi.load("kernel32.dll");
  api = {
    IsUserAnAdmin: shell32.func("bool IsUserAnAdmin()"),
    ShellExecuteW: shell32.func("intptr_t ShellExecuteW(void *hwnd, str16 operation, str16 file, str16 parameters, str16 directory, int showCmd)"),
    GetCurrentProcess: kernel32.func("void *GetCurrentProcess()"),
    OpenProcessToken: advapi32.func("bool OpenProcessToken(void *process, uint32 access, _Out_ void **token)"),
    GetTokenInformation: advapi32.func("bool GetTokenInformation(void *token, int infoClass, _Out_ uint32 *info, uint32 length, _Out_ uint32 *returnLength)"),
    CloseHandle: kernel32.func("bool CloseHandle(void *handle)"),
  };
  return api;
}

function getElevationType() {
  const { GetCurrentProcess, OpenProcessToken, GetTokenInformation, CloseHandle } = getApi();
  const token = [null];
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, token)) {
    return null;
  }

  try {
    const type = [0];
    return GetTokenInformation(token[0], TOKEN_ELEVATION_TYPE, type, 4, [0]) ? type[0] : null;
  } finally {
    CloseHandle(token[0]);
  }
}

export function isElevated() {
  return getApi().IsUserAnAdmin();
}

export function canElevate() {
  return isElevated() || getElevationType() === TOKEN_ELEVATION_TYPE_LIMITED;
}

export function relaunchAsAdmin(exePath, args) {
  const parameters = args.map((arg) => `"${arg}"`).join(" ");
  return getApi().ShellExecuteW(null, "runas", exePath, parameters, process.cwd(), SW_SHOWNORMAL) > 32;
}
