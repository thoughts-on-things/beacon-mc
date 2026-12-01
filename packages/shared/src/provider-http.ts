// Shared HTTP core for mod-provider clients. Owns the three behaviours
// every provider client needs and that must stay identical between them:
//
//   1. Single-flight + TTL cache. Concurrent identical requests collapse
//      to one in-flight promise, and the result is cached for the TTL so
//      re-rendering a catalog or refreshing the page doesn't re-hit the
//      upstream API.
//   2. Rate-limit awareness. When the upstream sends
//      `X-RateLimit-Remaining` (Modrinth does; CurseForge doesn't), the
//      client sleeps once headroom drops below a floor so a search storm
//      never trips a 429.
//   3. Retry-with-backoff on 429/5xx, honouring `Retry-After`.
//
// Provider clients compose this (see modrinth-client.ts /
// curseforge-client.ts) and keep only their API mapping. Errors are
// produced through the `errors` factory so a client can throw its own
// subclasses (ModrinthNotFoundError et al) while generic callers keep
// catching the ModProvider* base family.

import {
  ModProviderError,
  ModProviderNotFoundError,
  ModProviderRateLimitedError,
  type ModProviderFetcher,
  type ModProviderFetchInit,
  type ModProviderFetchResponse,
} from "./mod-provider.js";
import { sleep } from "./util.js";

export type ProviderHttpErrors = {
  notFound: (resource: string) => ModProviderNotFoundError;
  rateLimited: (message: string, retryAfterMs: number) => ModProviderRateLimitedError;
  error: (
    message: string,
    detail?: { status?: number; body?: string },
  ) => ModProviderError;
};

const DEFAULT_ERRORS: ProviderHttpErrors = {
  notFound: (resource) => new ModProviderNotFoundError(resource),
  rateLimited: (message, retryAfterMs) =>
    new ModProviderRateLimitedError(message, retryAfterMs),
  error: (message, detail) => new ModProviderError(message, detail),
};

export type ProviderHttpOptions = {
  baseUrl: string;
  // Short provider name woven into error messages ("modrinth 503 at …").
  label: string;
  // Static headers sent on every request (User-Agent, x-api-key, …).
  headers?: Record<string, string>;
  cacheTtlMs?: number;
  // When `X-RateLimit-Remaining` drops below this floor, the next request
  // sleeps until the rate-limit window resets.
  rateLimitFloor?: number;
  requestTimeoutMs?: number;
  // Cap how many times a single request retries on 429/503/5xx.
  maxRetries?: number;
  fetcher?: ModProviderFetcher;
  now?: () => number;
  errors?: ProviderHttpErrors;
};

const DEFAULT_CACHE_TTL_MS = 60_000;
const DEFAULT_RATE_FLOOR = 30;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RETRIES = 2;

type CacheEntry<T> = { value: T; expiresAt: number };

type RequestSpec = {
  method: "GET" | "POST";
  path: string;
  // JSON-serializable POST body; part of the cache key.
  body?: unknown;
};

export class ProviderHttp {
  private readonly baseUrl: string;
  private readonly label: string;
  private readonly headers: Record<string, string>;
  private readonly cacheTtlMs: number;
  private readonly rateFloor: number;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetcher: ModProviderFetcher;
  private readonly now: () => number;
  private readonly errors: ProviderHttpErrors;

  private readonly cache = new Map<string, CacheEntry<unknown>>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  // ms-epoch when the client may make its next request. Set when we
  // observe a 429 or when remaining headroom drops below `rateFloor`.
  private nextAllowedAt = 0;

  constructor(options: ProviderHttpOptions) {
    this.baseUrl = options.baseUrl;
    this.label = options.label;
    this.headers = options.headers ?? {};
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.rateFloor = options.rateLimitFloor ?? DEFAULT_RATE_FLOOR;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.fetcher = options.fetcher ?? defaultFetcher;
    this.now = options.now ?? Date.now;
    this.errors = options.errors ?? DEFAULT_ERRORS;
  }

  async get<T>(path: string): Promise<T> {
    return this.cached<T>({ method: "GET", path });
  }

  async post<T>(path: string, body: unknown): Promise<T> {
    return this.cached<T>({ method: "POST", path, body });
  }

  invalidate(path?: string): void {
    if (path === undefined) {
      this.cache.clear();
      return;
    }
    // Match every cached request for the path regardless of method/body.
    for (const key of [...this.cache.keys()]) {
      if (key.includes(` ${path} `)) this.cache.delete(key);
    }
  }

  private cacheKey(spec: RequestSpec): string {
    return `${spec.method} ${spec.path} ${spec.body === undefined ? "" : JSON.stringify(spec.body)}`;
  }

  private async cached<T>(spec: RequestSpec): Promise<T> {
    const key = this.cacheKey(spec);
    const cached = this.cache.get(key) as CacheEntry<T> | undefined;
    if (cached && cached.expiresAt > this.now()) {
      return cached.value;
    }
    const inflight = this.inflight.get(key) as Promise<T> | undefined;
    if (inflight) return inflight;

    const promise = this.fetchWithRetry<T>(spec)
      .then((value) => {
        this.cache.set(key, { value, expiresAt: this.now() + this.cacheTtlMs });
        return value;
      })
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, promise);
    return promise;
  }

  private async fetchWithRetry<T>(spec: RequestSpec): Promise<T> {
    let attempt = 0;
    let lastError: unknown;
    // attempt 0 + maxRetries retries → maxRetries+1 total tries
    while (attempt <= this.maxRetries) {
      try {
        await this.respectRateLimit();
        return await this.fetchOnce<T>(spec);
      } catch (err) {
        lastError = err;
        if (err instanceof ModProviderNotFoundError) throw err;
        if (err instanceof ModProviderRateLimitedError) {
          this.nextAllowedAt = this.now() + err.retryAfterMs;
          if (attempt >= this.maxRetries) throw err;
        } else if (err instanceof ModProviderError) {
          if (attempt >= this.maxRetries) throw err;
        } else {
          throw err;
        }
        attempt += 1;
      }
    }
    throw lastError ?? this.errors.error(`${this.label} retries exhausted`);
  }

  private async fetchOnce<T>(spec: RequestSpec): Promise<T> {
    const url = `${this.baseUrl}${spec.path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    let response: ModProviderFetchResponse;
    try {
      const init: ModProviderFetchInit = {
        method: spec.method,
        headers: {
          ...this.headers,
          Accept: "application/json",
          ...(spec.body !== undefined
            ? { "Content-Type": "application/json" }
            : {}),
        },
        signal: controller.signal,
        ...(spec.body !== undefined ? { body: JSON.stringify(spec.body) } : {}),
      };
      response = await this.fetcher(url, init);
    } finally {
      clearTimeout(timer);
    }

    const remainingHeader = response.headers["x-ratelimit-remaining"];
    if (remainingHeader) {
      const remaining = Number(remainingHeader);
      if (Number.isFinite(remaining) && remaining < this.rateFloor) {
        const resetHeader = response.headers["x-ratelimit-reset"];
        const resetSeconds = Number(resetHeader);
        if (Number.isFinite(resetSeconds) && resetSeconds > 0) {
          this.nextAllowedAt = this.now() + resetSeconds * 1000;
        }
      }
    }

    if (response.status === 200) {
      const body = await response.text();
      return JSON.parse(body) as T;
    }
    if (response.status === 404) {
      throw this.errors.notFound(spec.path);
    }
    if (response.status === 429) {
      const retry = parseRetryAfter(response.headers["retry-after"]);
      throw this.errors.rateLimited(
        `${this.label} rate-limited at ${spec.path}`,
        retry,
      );
    }
    if (response.status >= 500 && response.status < 600) {
      const body = await safeText(response);
      throw this.errors.error(
        `${this.label} ${response.status} at ${spec.path}`,
        { status: response.status, body },
      );
    }
    const body = await safeText(response);
    throw this.errors.error(
      `${this.label} unexpected ${response.status} at ${spec.path}`,
      { status: response.status, body },
    );
  }

  private async respectRateLimit(): Promise<void> {
    const sleepMs = this.nextAllowedAt - this.now();
    if (sleepMs <= 0) return;
    await sleep(sleepMs);
  }
}

function parseRetryAfter(header: string | undefined): number {
  if (header === undefined) return 5_000;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  return 5_000;
}

async function safeText(response: ModProviderFetchResponse): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

// ---- Default fetcher backed by global fetch ----

export const defaultFetcher: ModProviderFetcher = async (url, init) => {
  const res = await fetch(url, {
    method: init.method,
    headers: init.headers,
    signal: init.signal,
    ...(init.body !== undefined ? { body: init.body } : {}),
  });
  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return {
    status: res.status,
    headers,
    text: () => res.text(),
  };
};
