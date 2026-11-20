import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";

/**
 * The connection is created on first use, not at import time, so the app
 * builds without a database (e.g. the first Vercel build). Queries made
 * without one fail with DatabaseNotConfiguredError.
 */

export class DatabaseNotConfiguredError extends Error {
  constructor() {
    super("Falta la variable de entorno DATABASE_URL (cadena de conexión de PostgreSQL)");
    this.name = "DatabaseNotConfiguredError";
  }
}

/** Variable names hosting integrations use for the connection string. */
const URL_ENV_KEYS = [
  "DATABASE_URL",
  "POSTGRES_URL",
  "DATABASE_URL_UNPOOLED",
  "POSTGRES_URL_NON_POOLING",
];

export function findDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const key of URL_ENV_KEYS) {
    const value = env[key]?.trim();
    if (value) return value;
  }
  // Vercel Storage lets you add a custom prefix (e.g. STORAGE_DATABASE_URL).
  for (const [key, value] of Object.entries(env)) {
    if (/_(DATABASE_URL|POSTGRES_URL)$/.test(key) && value?.trim()) return value.trim();
  }
  return undefined;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * TLS settings for the connection string. node-postgres treats
 * `sslmode=require` as `verify-full`, which rejects providers whose
 * certificates aren't publicly trusted (e.g. Supabase's pooler), so
 * require/prefer get libpq's meaning instead: encrypted, unverified.
 * verify-ca/verify-full are left to node-postgres. Without sslmode, remote
 * hosts use TLS and local or Docker hosts ("db") don't.
 * DATABASE_SSL=require|disable overrides the guess.
 */
export function connectionConfig(
  rawUrl: string,
  override = (process.env.DATABASE_SSL ?? "").trim().toLowerCase(),
): Pick<PoolConfig, "connectionString" | "ssl"> {
  const forceOn = override === "require" || override === "true";
  const forceOff = override === "disable" || override === "false";

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { connectionString: rawUrl, ssl: forceOn ? { rejectUnauthorized: false } : undefined };
  }

  const mode = (url.searchParams.get("sslmode") ?? "").toLowerCase();
  if ((mode === "verify-ca" || mode === "verify-full") && !forceOff) {
    return { connectionString: rawUrl };
  }

  url.searchParams.delete("sslmode");
  const connectionString = url.toString();

  if (forceOff || mode === "disable") return { connectionString, ssl: false };
  if (forceOn || mode === "require" || mode === "prefer") {
    return { connectionString, ssl: { rejectUnauthorized: false } };
  }

  const host = url.hostname;
  const local = LOCAL_HOSTS.has(host) || !host.includes(".");
  return { connectionString, ssl: local ? undefined : { rejectUnauthorized: false } };
}

const UNREACHABLE_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "ECONNRESET",
  "28P01", // invalid password
  "28000", // invalid authorization
  "3D000", // database does not exist
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

/** Tells "no database configured" and "can't reach it" apart from other errors. */
export function classifyDatabaseError(err: unknown): "not_configured" | "unreachable" | null {
  if (err instanceof DatabaseNotConfiguredError) return "not_configured";
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } } | null;
  const code = e?.code ?? e?.cause?.code;
  if (code && UNREACHABLE_CODES.has(code)) return "unreachable";
  const message = `${e?.message ?? ""} ${e?.cause?.message ?? ""}`;
  if (/connection terminated|timeout expired|self[- ]signed certificate/i.test(message)) {
    return "unreachable";
  }
  return null;
}

function createDb() {
  const databaseUrl = findDatabaseUrl();
  if (!databaseUrl) throw new DatabaseNotConfiguredError();

  const pool = new Pool({
    ...connectionConfig(databaseUrl),
    connectionTimeoutMillis: 15_000,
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
