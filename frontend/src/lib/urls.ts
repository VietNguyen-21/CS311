export const MAX_WEB_URL_LENGTH = 2048;

export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function validateWebUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "URL không được để trống.";
  }
  if (trimmed.length > MAX_WEB_URL_LENGTH) {
    return `URL vượt quá giới hạn ${MAX_WEB_URL_LENGTH} ký tự.`;
  }
  if (safeHttpUrl(trimmed) === null) {
    return "URL phải là địa chỉ http:// hoặc https:// hợp lệ.";
  }
  return null;
}
