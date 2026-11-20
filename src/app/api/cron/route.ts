import { ensureDatabaseSchema } from "@/db/bootstrap";
import { runInBackground } from "@/lib/background";
import { logCronCall } from "@/lib/cron-log";
import { getRadarStatus, runGuildRadarSweep } from "@/lib/guild-radar";
import { runSync, type SyncResult } from "@/lib/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Finish comfortably before Vercel's 300 s function limit. */
const BUDGET_MS = 260_000;
/** On serverless, refresh guild rosters every ~30 min instead of every reading. */
const RADAR_EVERY_MS = 25 * 60_000;

type CronWork = {
  sync: SyncResult;
  radar: { ran: boolean; guildsUpdated: number };
  tookMs: number;
};

/** One scheduled reading plus, when due, a time-boxed guild roster sweep. */
async function runScheduledWork(startedAt: number): Promise<CronWork> {
  await ensureDatabaseSchema();
  const sync = await runSync();

  let radar = { ran: false, guildsUpdated: 0 };
  const deadline = startedAt + BUDGET_MS;
  if (Date.now() < deadline - 30_000) {
    const status = await getRadarStatus();
    const directoryAge = status.lastDirectorySyncAt
      ? Date.now() - Date.parse(status.lastDirectorySyncAt)
      : Number.POSITIVE_INFINITY;
    if (status.scannedGuilds < status.activeGuilds || directoryAge > RADAR_EVERY_MS) {
      radar = { ran: true, guildsUpdated: await runGuildRadarSweep("background", { deadline }) };
    }
  }

  return { sync, radar, tookMs: Date.now() - startedAt };
}

/**
 * Scheduled reading for hosts without a long-running process (Vercel).
 * Call it every 5 minutes from an external scheduler such as cron-job.org.
 *
 * If CRON_SECRET is set, the request must carry it as `?key=<secret>` or
 * `Authorization: Bearer <secret>` (what Vercel Cron sends).
 *
 * The response is immediate and the reading continues in the background:
 * external schedulers stop waiting after ~30 s, while a reading takes over a
 * minute. Add `&wait=1` to wait for the result instead.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  const params = new URL(request.url).searchParams;

  const userAgent = request.headers.get("user-agent");

  if (secret) {
    const key = (params.get("key") ?? "").trim();
    const header = (request.headers.get("authorization") ?? "").trim();
    if (key !== secret && header !== `Bearer ${secret}`) {
      await logCronCall(key ? "bad_key" : "missing_key", userAgent);
      return Response.json(
        {
          error: "No autorizado",
          detail: key
            ? "La clave de ?key= no coincide con CRON_SECRET en Vercel. Usa una clave solo con letras y números, y vuelve a desplegar si la cambiaste."
            : "Falta la clave: añade ?key=TU_CRON_SECRET al final de la dirección.",
        },
        { status: 401 },
      );
    }
  }

  await logCronCall("ok", userAgent);
  const startedAt = Date.now();

  if (params.get("wait") === "1") {
    try {
      const work = await runScheduledWork(startedAt);
      return Response.json(work, {
        status: work.sync.status === "error" ? 502 : 200,
        headers: { "Cache-Control": "no-store" },
      });
    } catch (err) {
      console.error("[grindhero] GET /api/cron", err);
      return Response.json(
        { error: err instanceof Error ? err.message : "Error desconocido" },
        { status: 500 },
      );
    }
  }

  runInBackground(async () => {
    const work = await runScheduledWork(startedAt);
    console.log(
      `[grindhero] cron: lectura ${work.sync.status}, gremios actualizados ${work.radar.guildsUpdated}, ${work.tookMs} ms`,
    );
  });

  return Response.json(
    { status: "started", message: "Lectura iniciada en segundo plano." },
    { headers: { "Cache-Control": "no-store" } },
  );
}
