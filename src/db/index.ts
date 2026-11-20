import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";

/**
 * The connection is created on first use, not at import time, so the app
 * builds without DATABASE_URL (e.g. the first Vercel build before a database
 * is attached). Any query without it fails with a clear message.
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/**
 * Hosted PostgreSQL (Neon, Supabase, Railway...) needs TLS; a local or Docker
 * service name ("db") usually doesn't. `sslmode=` in the URL always wins, and
 * DATABASE_SSL=require|disable overrides the guess.
 */
function sslFor(url: string): PoolConfig["ssl"] {
  const override = (process.env.DATABASE_SSL ?? "").trim().toLowerCase();
  if (override === "disable" || override === "false") return undefined;
  if (/[?&]sslmode=/i.test(url)) return undefined;
  if (override === "require" || override === "true") return { rejectUnauthorized: false };

  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return undefined;
  }
  const local = LOCAL_HOSTS.has(host) || !host.includes(".");
  return local ? undefined : { rejectUnauthorized: false };
}

function createDb() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "Falta la variable de entorno DATABASE_URL (cadena de conexión de PostgreSQL)",
    );
  }
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: sslFor(databaseUrl),
    // Serverless hosts run many small instances: keep each one's pool small.
    max: process.env.VERCEL ? 3 : 10,
  });
  return drizzle(pool);
}

type Database = ReturnType<typeof createDb>;

const globalForDb = globalThis as typeof globalThis & {
  __grindHeroDb?: Database;
};

function getDb(): Database {
  if (!globalForDb.__grindHeroDb) globalForDb.__grindHeroDb = createDb();
  return globalForDb.__grindHeroDb;
}

export const db: Database = new Proxy({} as Database, {
  get(_target, prop) {
    const real = getDb();
    const value = Reflect.get(real, prop, real);
    return typeof value === "function" ? value.bind(real) : value;
  },
});
