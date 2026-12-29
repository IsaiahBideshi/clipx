export function getIpcErrorMessage(error) {
  return String(error?.message || "")
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "")
    .trim();
}
