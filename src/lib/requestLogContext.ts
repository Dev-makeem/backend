import type { Request } from "express";

/** Query params safe to log or export. Shared with the Sentry sanitizer. */
export const SAFE_QUERY_KEYS: ReadonlySet<string> = new Set([
  "limit",
  "maxPrice",
  "minPrice",
  "offset",
  "owner",
  "page",
  "resourceType",
  "sort",
  "verificationStatus",
]);

// Query value limits: prevent unbounded arrays and long strings in logs
const QUERY_LIMITS = {
  maxStringLength: 1000,
  maxArrayLength: 50,
  maxArrayItemLength: 100,
};

export type LogQueryValue = string | string[] | number | boolean;

export interface RequestLogContext {
  path: string;
  query?: Record<string, LogQueryValue>;
}

function isSafeQueryValue(value: unknown): value is string | string[] {
  return (
    typeof value === "string" ||
    (Array.isArray(value) && value.every((item) => typeof item === "string"))
  );
}

/**
 * Truncate a string to the configured limit, preserving the original request unchanged.
 */
function truncateString(str: string): string {
  return str.length > QUERY_LIMITS.maxStringLength
    ? str.slice(0, QUERY_LIMITS.maxStringLength) + "[...]"
    : str;
}

function summarizeSearchParam(rawSearch: unknown): {
  hasSearch: boolean;
  searchCount: number;
  searchLength: number;
} {
  if (!isSafeQueryValue(rawSearch)) {
    return { hasSearch: false, searchCount: 0, searchLength: 0 };
  }

  const values = Array.isArray(rawSearch) ? rawSearch : [rawSearch];
  
  // Limit array size
  const limitedValues = values.slice(0, QUERY_LIMITS.maxArrayLength);
  
  const nonEmptyValues = limitedValues.filter((v) => v.trim().length > 0);
  const searchLength = limitedValues.reduce((acc, v) => acc + v.length, 0);

  return {
    hasSearch: nonEmptyValues.length > 0,
    searchCount: limitedValues.length,
    searchLength,
  };
}

export function getRequestLogContext(req: Request): RequestLogContext {
  const rawQuery = req.query ?? {};

  const query: Record<string, LogQueryValue> = Object.fromEntries(
    Object.entries(rawQuery)
      .filter(
        ([key, value]) => SAFE_QUERY_KEYS.has(key) && isSafeQueryValue(value),
      )
      .map(([key, value]) => {
        if (typeof value === "string") {
          return [key, truncateString(value)];
        }
        // Array of strings: truncate each item and limit array length
        const truncated = value
          .slice(0, QUERY_LIMITS.maxArrayLength)
          .map((item) => truncateString(item));
        return [key, truncated];
      }),
  );

  if ("search" in rawQuery) {
    const summary = summarizeSearchParam(rawQuery.search);
    query.hasSearch = summary.hasSearch;
    query.searchCount = summary.searchCount;
    query.searchLength = summary.searchLength;
  }

  return {
    path: req.path,
    ...(Object.keys(query).length > 0 ? { query } : {}),
  };
}