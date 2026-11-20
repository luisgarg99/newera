import { sql } from "drizzle-orm";
import { db } from "@/db";
import { ensureDatabaseSchema } from "@/db/bootstrap";
import { cronCalls } from "@/db/schema";

export type CronCallResult = "ok" | "missing_key" | "bad_key";

export type CronStatus = {
  /** "cron": readings depend on /api/cron (Vercel); "scheduler": built-in timer. */
  mode: "cron" | "scheduler";
  secretConfigured: boolean;
  lastCall: { at: string; result: CronCallResult } | null;
  lastOkAt: string | null;
  lastHour: { ok: number; rejected: number };
};

const globalForCronLog = globalThis as typeof globalThis & {
  __grindHeroLastRejectedLog?: number;
};

const toIso = (value: unknown): string | null => {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

/** Records a call to /api/cron. Never throws: logging must not break readings. */
export async function logCronCall(result: CronCallResult, userAgent: string | null) {
  try {
    // Rejected calls are throttled so nobody can flood the table.
    if (result !== "ok") {
      const last = globalForCronLog.__grindHeroLastRejectedLog ?? 0;
      if (Date.now() - last < 30_000) return;
      globalForCronLog.__grindHeroLastRejectedLog = Date.now();
    }
    await ensureDatabaseSchema();
    await db.insert(cronCalls).values({
      calledAt: new Date(),
      result,
      userAgent: userAgent ? userAgent.slice(0, 200) : null,
    });
    await db.execute(sql`DELETE FROM cron_calls WHERE id <= (SELECT max(id) - 500 FROM cron_calls)`);
  } catch (err) {
    console.warn("[grindhero] no se pudo registrar la llamada del cron", err);
  }
}

export async function getCronStatus(): Promise<CronStatus> {
  await ensureDatabaseSchema();
  const res = await db.execute(sql`
    SELECT
      (SELECT called_at FROM cron_calls ORDER BY id DESC LIMIT 1) AS last_at,
      (SELECT result FROM cron_calls ORDER BY id DESC LIMIT 1) AS last_result,
      (SELECT max(called_at) FROM cron_calls WHERE result = 'ok') AS last_ok_at,
      (SELECT count(*) FROM cron_calls
        WHERE result = 'ok' AND called_at > now() - interval '1 hour')::int AS ok_hour,
      (SELECT count(*) FROM cron_calls
        WHERE result <> 'ok' AND called_at > now() - interval '1 hour')::int AS rejected_hour
  `);
  const r = res.rows[0] ?? {};
  const lastAt = toIso(r.last_at);
  const lastResult = String(r.last_result ?? "");

  return {
    mode: process.env.VERCEL ? "cron" : "scheduler",
    secretConfigured: Boolean(process.env.CRON_SECRET?.trim()),
    lastCall:
      lastAt && (lastResult === "ok" || lastResult === "missing_key" || lastResult === "bad_key")
        ? { at: lastAt, result: lastResult }
        : null,
    lastOkAt: toIso(r.last_ok_at),
    lastHour: { ok: Number(r.ok_hour ?? 0), rejected: Number(r.rejected_hour ?? 0) },
  };
}
