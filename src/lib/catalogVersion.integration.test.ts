import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for Postgres integration tests");

const REPLICAS = 8;
const BUMPS_PER_REPLICA = 5;
const TOTAL_BUMPS = REPLICAS * BUMPS_PER_REPLICA;

// The counter is a global singleton, so use a throwaway database instead of
// deleting the row from a shared one.
const isolatedName = `catalog_version_${randomUUID().replaceAll("-", "")}`;
const isolatedUrl = new URL(databaseUrl);
isolatedUrl.pathname = `/${isolatedName}`;

const admin = postgres(databaseUrl, { max: 1 });
const clients: postgres.Sql[] = [];

function connect(): postgres.Sql {
  const client = postgres(isolatedUrl.toString(), { max: 1, onnotice: () => {} });
  clients.push(client);
  return client;
}

/** Load a separate module instance (own memo) bound to its own connection. */
async function createReplica() {
  const client = connect();
  vi.resetModules();
  vi.doMock("../db/client.js", () => ({ db: drizzle(client) }));
  const catalog = await import("./catalogVersion.js");
  // Open the connection now so the bumps overlap instead of racing to connect.
  const [row] = await client<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  return { catalog, pid: row!.pid };
}

describe("catalog version counter", () => {
  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${isolatedName}"`);
    await migrate(drizzle(connect()), { migrationsFolder: "drizzle" });
  }, 60_000);

  afterAll(async () => {
    vi.doUnmock("../db/client.js");
    await Promise.all(clients.map((client) => client.end()));
    await admin.unsafe(`DROP DATABASE IF EXISTS "${isolatedName}" WITH (FORCE)`);
    await admin.end();
  });

  it("issues distinct contiguous versions to concurrent connections", async () => {
    const observer = connect();
    const replicas = [];
    for (let i = 0; i < REPLICAS; i++) replicas.push(await createReplica());
    expect(new Set(replicas.map(({ pid }) => pid)).size).toBe(REPLICAS);

    expect(await observer`SELECT id FROM catalog_version`).toHaveLength(0);

    const versions = await Promise.all(
      replicas.flatMap(({ catalog }) =>
        Array.from({ length: BUMPS_PER_REPLICA }, () => catalog.bumpCatalogVersion()),
      ),
    );

    expect([...versions].sort((a, b) => a - b)).toEqual(
      Array.from({ length: TOTAL_BUMPS }, (_, index) => index + 1),
    );

    const rows = await observer`SELECT id, version FROM catalog_version`;
    expect([...rows]).toEqual([{ id: "global", version: TOTAL_BUMPS }]);

    const forced = await Promise.all(
      replicas.map(({ catalog }) => catalog.getCatalogVersion({ force: true })),
    );
    expect(forced).toEqual(Array(REPLICAS).fill(TOTAL_BUMPS));
  });
});
