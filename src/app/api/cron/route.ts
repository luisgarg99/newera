import { ensureDatabaseSchema } from "@/db/bootstrap";
import { getRadarStatus, runGuildRadarSweep } from "@/lib/guild-radar";
import { runSync } from "@/lib/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Finish comfortably before Vercel's 300 s function limit. */
const BUDGET_MS = 260_000;
/** On serverless, refresh guild rosters every ~30 min instead of every reading. */
const RADAR_EVERY_MS = 25 * 60_000;

/**
 * Scheduled reading for hosts without a long-running process (Vercel).
 * Call it every 5 minutes from an external scheduler (e.g. cron-job.org).
 * If CRON_SECRET is set, the request must carry it as
 * `Authorization: Bearer <secret>` (what Vercel Cron sends) or `?key=<secret>`.
 */
function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return true;
  const header = request.headers.get("authorization") ?? "";
  const key = new URL(request.url).searchParams.get("key") ?? "";
  return header === `Bearer ${secret}` || key === secret;
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return Response.json({ error: "No autorizado" }, { status: 401 });
  }

  const startedAt = Date.now();
  try {
    await ensureDatabaseSchema();
    const sync = await runSync();

    let radar: { ran: boolean; guildsUpdated: number } = { ran: false, guildsUpdated: 0 };
    const deadline = startedAt + BUDGET_MS;
    if (Date.now() < deadline - 30_000) {
      const status = await getRadarStatus();
      const directoryAge = status.lastDirectorySyncAt
        ? Date.now() - Date.parse(status.lastDirectorySyncAt)
        : Number.POSITIVE_INFINITY;
      if (status.scannedGuilds < status.activeGuilds || directoryAge > RADAR_EVERY_MS) {
        const guildsUpdated = await runGuildRadarSweep("background", { deadline });
        radar = { ran: true, guildsUpdated };
      }
    }

    return Response.json(
      { sync, radar, tookMs: Date.now() - startedAt },
      { status: sync.status === "error" ? 502 : 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("[grindhero] GET /api/cron", err);
    return Response.json(
      { error: err instanceof Error ? err.message : "Error desconocido" },
      { status: 500 },
    );
  }
}
