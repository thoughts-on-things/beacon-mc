import "server-only";

import { headers } from "next/headers";

function firstHeaderValue(value: string | null): string | null {
  return value?.split(",")[0]?.trim() || null;
}

export async function getRequestOrigin(): Promise<string> {
  const h = await headers();
  const host = firstHeaderValue(h.get("x-forwarded-host")) ?? h.get("host");
  if (host) {
    const forwardedProto = firstHeaderValue(h.get("x-forwarded-proto"));
    const proto =
      forwardedProto === "http" || forwardedProto === "https"
        ? forwardedProto
        : null;
    const fallbackProto =
      host.startsWith("localhost") || host.startsWith("127.0.0.1")
        ? "http"
        : "https";
    return `${proto ?? fallbackProto}://${host}`;
  }

  return (process.env.PUBLIC_APP_URL ?? "http://localhost:3000").replace(
    /\/+$/,
    "",
  );
}
