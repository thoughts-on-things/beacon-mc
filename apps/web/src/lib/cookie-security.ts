export function shouldUseSecureCookies(): boolean {
  const publicUrl = (process.env.PUBLIC_APP_URL ?? "").trim();
  if (publicUrl.startsWith("https://")) return true;
  if (allowsInsecureLocalUrl(publicUrl)) return false;

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "PUBLIC_APP_URL must use https:// in production so auth cookies are marked Secure.",
    );
  }

  return false;
}

function allowsInsecureLocalUrl(value: string): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "http:" &&
      (url.hostname === "localhost" ||
        url.hostname === "127.0.0.1" ||
        url.hostname === "::1" ||
        url.hostname === "0.0.0.0")
    );
  } catch {
    return false;
  }
}
