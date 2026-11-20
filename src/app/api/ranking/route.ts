import { classifyDatabaseError } from "@/db";
import { ensureDatabaseSchema } from "@/db/bootstrap";
import { runInBackground } from "@/lib/background";
import { getLeaderboard, resolveTimeZone } from "@/lib/stats";
import { getLastSuccessfulSync, getSyncState, runSync, SYNC_INTERVAL_MS } from "@/lib/sync";

export const dynamic = "force-dynamic";
// A background reading takes ~70 s (the game rate-limits requests).
export const maxDuration = 300;

export async function GET(request: Request) {
  try {
    await ensureDatabaseSchema();
    const { searchParams } = new URL(request.url);
    const timeZone = await resolveTimeZone(searchParams.get("tz"));

    // Safety net in case the background scheduler is not running: kick off a
    // scan when there is no data yet or it has gone stale. Never awaited — a
    // scan takes about a minute and the page follows its progress instead.
    const lastSync = await getLastSuccessfulSync();
    if (!lastSync || Date.now() - lastSync.getTime() > SYNC_INTERVAL_MS * 1.5) {
      runInBackground(() => runSync());
    }

    const board = await getLeaderboard(timeZone);
    return Response.json(
      { ...board, sync: getSyncState() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("[grindhero] /api/ranking", err);
    const kind = classifyDatabaseError(err);
    if (kind) {
      return Response.json(
        {
          error:
            kind === "not_configured"
              ? "Falta conectar la base de datos."
              : "No se pudo conectar con la base de datos.",
          code: kind === "not_configured" ? "db_not_configured" : "db_unreachable",
        },
        { status: 503 },
      );
    }
    return Response.json({ error: "No se pudo cargar el ranking." }, { status: 500 });
  }
}
