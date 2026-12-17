import type { Event } from "@sentry/node";
import { SAFE_QUERY_KEYS } from "./requestLogContext.js";

const FILTERED = "[Filtered]";
const CIRCULAR = "[Circular]";
const TRUNCATED = "[Truncated]";

/** Containers nested deeper than this are replaced rather than exported. */
export const MAX_SANITIZE_DEPTH = 8;

/** Lowercase substrings that mark a key as sensitive. */
const SENSITIVE_KEY_PARTS = [
  "password",
  "secret",
  "key",
  "token",
  "authorization",
  "x-payment",
  "x402",
  "signedxdr",
];

/** Lowercase keys whose string values are URLs (SDK breadcrumbs, trace data, headers). */
const URL_KEYS = new Set(["url", "http.url", "http.target", "url.full", "referer", "referrer"]);

/** Lowercase keys whose string values are raw query strings. */
const QUERY_KEYS = new Set(["query_string", "http.query", "url.query"]);

type QueryParams = NonNullable<Event["request"]>["query_string"];

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_KEY_PARTS.some((part) => lower.includes(part));
}

/** Keep only allowlisted params. Names are compared after percent-decoding. */
function sanitizeQueryString(raw: string): string {
  const prefix = raw.startsWith("?") ? "?" : "";
  const query = raw.slice(prefix.length).split("#", 1)[0];
  const safe = [...new URLSearchParams(query)].filter(([name]) => SAFE_QUERY_KEYS.has(name));
  return safe.length > 0 ? prefix + new URLSearchParams(safe).toString() : "";
}

/** Sanitize any of the three query_string shapes the SDK allows, keeping the shape. */
function sanitizeQueryParams(query: QueryParams): QueryParams {
  if (typeof query === "string") return sanitizeQueryString(query);
  if (Array.isArray(query)) return query.filter(([name]) => SAFE_QUERY_KEYS.has(name));
  if (query) {
    return Object.fromEntries(Object.entries(query).filter(([name]) => SAFE_QUERY_KEYS.has(name)));
  }
  return query;
}

/**
 * Drop credentials, the fragment and non-allowlisted params from an absolute or
 * relative URL. The path is left byte-for-byte intact.
 */
function sanitizeUrl(raw: string): string {
  const withoutFragment = raw.split("#", 1)[0];
  const queryStart = withoutFragment.indexOf("?");
  const base = queryStart === -1 ? withoutFragment : withoutFragment.slice(0, queryStart);
  const query = queryStart === -1 ? "" : withoutFragment.slice(queryStart);
  return base.replace(/^((?:[a-z][a-z\d+.-]*:)?\/\/)[^/]*@/i, "$1") + sanitizeQueryString(query);
}

function sanitizeEntry(key: string, value: unknown, ancestors: readonly object[]): unknown {
  if (isSensitiveKey(key)) return FILTERED;
  if (typeof value === "string") {
    const lower = key.toLowerCase();
    if (URL_KEYS.has(lower)) return sanitizeUrl(value);
    if (QUERY_KEYS.has(lower)) return sanitizeQueryString(value);
  }
  return sanitizeValue(value, ancestors);
}

/**
 * Copy structured data with sensitive keys filtered at every level. Arrays stay
 * arrays of the same length. `ancestors` is the current path, so an object that is
 * merely referenced twice is not mistaken for a cycle.
 */
function sanitizeValue(value: unknown, ancestors: readonly object[] = []): unknown {
  // A copied toJSON() could reintroduce the original values on serialization.
  if (typeof value === "function") return "[Function]";
  if (value === null || typeof value !== "object" || value instanceof Date) return value;
  if (ArrayBuffer.isView(value)) return "[Binary]";
  if (ancestors.includes(value)) return CIRCULAR;
  if (ancestors.length >= MAX_SANITIZE_DEPTH) return TRUNCATED;

  const path = [...ancestors, value];
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, path));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, sanitizeEntry(key, item, path)]),
  );
}

function sanitizeRecord<T extends object>(record: T): T {
  return sanitizeValue(record) as T;
}

/**
 * The SDK may capture the body as a string. JSON is filtered structurally; anything
 * else (form data, truncated JSON) cannot be inspected reliably, so it is withheld.
 */
function sanitizeRequestData(data: unknown): unknown {
  if (typeof data !== "string" || data === "") return sanitizeValue(data);
  try {
    const parsed: unknown = JSON.parse(data);
    if (parsed !== null && typeof parsed === "object") {
      return JSON.stringify(sanitizeValue(parsed));
    }
  } catch {
    // Not JSON: fall through.
  }
  return FILTERED;
}

/** Return a copy of a Sentry event that is safe to export. */
export function sanitizeEvent<T extends Event>(event: T): T {
  const sanitized: Event = { ...event };

  if (event.request) {
    const request = { ...event.request };
    if (request.url !== undefined) request.url = sanitizeUrl(request.url);
    if (request.query_string !== undefined) {
      request.query_string = sanitizeQueryParams(request.query_string);
    }
    if (request.headers) request.headers = sanitizeRecord(request.headers);
    if (request.data !== undefined) request.data = sanitizeRequestData(request.data);
    sanitized.request = request;
  }
  if (event.extra) sanitized.extra = sanitizeRecord(event.extra);
  if (event.contexts) sanitized.contexts = sanitizeRecord(event.contexts);
  if (event.breadcrumbs) {
    sanitized.breadcrumbs = event.breadcrumbs.map((breadcrumb) =>
      breadcrumb.data ? { ...breadcrumb, data: sanitizeRecord(breadcrumb.data) } : breadcrumb,
    );
  }

  return sanitized as T;
}
