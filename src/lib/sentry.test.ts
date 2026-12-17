import type { ErrorEvent, NodeOptions } from "@sentry/node";
import { beforeAll, describe, expect, it, vi } from "vitest";

const { init } = vi.hoisted(() => ({ init: vi.fn() }));

vi.mock("@sentry/node", () => ({ init, captureException: vi.fn() }));
vi.mock("../config.js", () => ({
  config: { SENTRY_DSN: "https://public@sentry.example.test/1", NODE_ENV: "test" },
}));

import { initSentry } from "./sentry.js";
import { MAX_SANITIZE_DEPTH } from "./sentrySanitizer.js";

let options: NodeOptions;

/** Run an event through the beforeSend hook that was registered with the SDK. */
async function send(fields: Omit<ErrorEvent, "type">): Promise<ErrorEvent> {
  const result = await options.beforeSend!({ type: undefined, ...fields }, {});
  return result as ErrorEvent;
}

beforeAll(() => {
  initSentry();
  options = init.mock.calls[0]![0] as NodeOptions;
});

describe("breadcrumbs", () => {
  it("filters every entry and keeps safe metadata", async () => {
    const event = await send({
      breadcrumbs: [
        {
          category: "http",
          level: "info",
          timestamp: 1,
          data: {
            url: "https://api.example.test/pay?limit=5&sig=fixture-sig",
            "http.query": "?limit=5&sig=fixture-sig",
            status_code: 402,
            Authorization: "fixture-auth",
          },
        },
        { category: "stellar", message: "submitted", data: { signedXdr: "fixture-xdr", ledger: 42 } },
        { category: "console", message: "no data" },
      ],
    });

    expect(event.breadcrumbs).toEqual([
      {
        category: "http",
        level: "info",
        timestamp: 1,
        data: {
          url: "https://api.example.test/pay?limit=5",
          "http.query": "?limit=5",
          status_code: 402,
          Authorization: "[Filtered]",
        },
      },
      { category: "stellar", message: "submitted", data: { signedXdr: "[Filtered]", ledger: 42 } },
      { category: "console", message: "no data" },
    ]);
    expect(JSON.stringify(event)).not.toContain("fixture-");
  });
});

describe("structured data", () => {
  const nested = () => ({
    items: [{ id: 1, apiKey: "fixture-key" }, "plain", [{ password: "fixture-password" }]],
    user: { name: "Ada", auth: { refreshToken: "fixture-token" } },
  });
  const nestedSafe = {
    items: [{ id: 1, apiKey: "[Filtered]" }, "plain", [{ password: "[Filtered]" }]],
    user: { name: "Ada", auth: { refreshToken: "[Filtered]" } },
  };

  it("filters nested objects and arrays in data, extras and contexts", async () => {
    const event = await send({
      request: { headers: { authorization: "fixture-auth", accept: "*/*" }, data: nested() },
      extra: { payload: nested() },
      contexts: { custom: nested() },
    });

    expect(event.request?.headers).toEqual({ authorization: "[Filtered]", accept: "*/*" });
    expect(event.request?.data).toEqual(nestedSafe);
    expect(event.extra?.payload).toEqual(nestedSafe);
    expect(event.contexts?.custom).toEqual(nestedSafe);
    expect(JSON.stringify(event)).not.toContain("fixture-");
  });

  it("filters JSON string bodies and withholds unparseable ones", async () => {
    const json = await send({ request: { data: JSON.stringify(nested()) } });
    expect(JSON.parse(json.request?.data as string)).toEqual(nestedSafe);

    for (const data of ['{"password":"fixture-pass...', "password=fixture-pass"]) {
      expect((await send({ request: { data } })).request?.data).toBe("[Filtered]");
    }
  });

  it("handles cycles without flagging shared references or mutating the input", async () => {
    const shared = { ok: true };
    const circular: Record<string, unknown> = { token: "fixture-token", a: shared, b: shared };
    circular.self = circular;
    circular.list = [circular];

    const event = await send({ extra: { circular } });

    expect(event.extra?.circular).toEqual({
      token: "[Filtered]",
      a: { ok: true },
      b: { ok: true },
      self: "[Circular]",
      list: ["[Circular]"],
    });
    expect(JSON.stringify(event)).not.toContain("fixture-");
    expect(circular.token).toBe("fixture-token");
  });

  it("truncates data beyond the depth limit", async () => {
    let deep: Record<string, unknown> = { note: "fixture-deep" };
    for (let i = 0; i < MAX_SANITIZE_DEPTH; i++) deep = { child: deep };

    const serialized = JSON.stringify(await send({ extra: { deep } }));

    expect(serialized).toContain("[Truncated]");
    expect(serialized).not.toContain("fixture-deep");
  });
});

describe("request URL fields", () => {
  it("keeps the path and allowlisted params, including encoded and repeated ones", async () => {
    const query =
      "%6Cimit=5&sort=a&sort=b%20c&search=fixture-search&to%6Ben=fixture-token&sig=fixture%2Dsig&sig=fixture-sig2";
    const event = await send({
      request: {
        url: `https://user:fixture-pass@api.example.test/resources/a%20b?${query}#fixture-fragment`,
        query_string: query,
      },
    });

    expect(event.request).toEqual({
      url: "https://api.example.test/resources/a%20b?limit=5&sort=a&sort=b+c",
      query_string: "limit=5&sort=a&sort=b+c",
    });
    expect(decodeURIComponent(JSON.stringify(event.request))).not.toContain("fixture");
  });

  it("applies the same allowlist to object and tuple query strings", async () => {
    const object = await send({ request: { query_string: { limit: "5", sig: "fixture-sig" } } });
    expect(object.request?.query_string).toEqual({ limit: "5" });

    const tuples = await send({
      request: { query_string: [["sort", "a"], ["sig", "fixture-sig"], ["sort", "b"]] },
    });
    expect(tuples.request?.query_string).toEqual([["sort", "a"], ["sort", "b"]]);
  });

  it("leaves no dangling separator when every param is dropped", async () => {
    const event = await send({ request: { url: "/resources?sig=fixture-sig" } });
    expect(event.request?.url).toBe("/resources");
  });

  it("sanitizes transactions too", async () => {
    const event = await options.beforeSendTransaction!(
      { type: "transaction", request: { url: "/resources?limit=5&sig=fixture-sig" } },
      {},
    );
    expect(event?.request?.url).toBe("/resources?limit=5");
  });
});
