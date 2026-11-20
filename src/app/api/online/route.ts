import { ensureDatabaseSchema } from "@/db/bootstrap";
import { runInBackground } from "@/lib/background";
import { getOnlineReport } from "@/lib/online";
import { resolveTimeZone } from "@/lib/stats";
import { getLastSuccessfulSync, runSync, SYNC_INTERVAL_MS } from "@/lib/sync";

export const dynamic = "force-dynamic";
// A background reading takes ~70 s (the game rate-limits requests).
export const maxDuration = 300;

export async function GET(request: Request) {
  try {
    await ensureDatabaseSchema();
    const { searchParams } = new URL(request.url);
    const timeZone = await resolveTimeZone(searchParams.get("tz"));

    // Safety net if the background scheduler is not running: online status is
    // only meaningful with a fresh reading.
    const lastSync = await getLastSuccessfulSync();
    if (!lastSync || Date.now() - lastSync.getTime() > SYNC_INTERVAL_MS * 1.5) {
      runInBackground(() => runSync());
    }

    const report = await getOnlineReport(timeZone);
    return Response.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[grindhero] GET /api/online", err);
    return Response.json(
      { error: "No se pudo cargar la lista de jugadores en línea." },
      { status: 500 },
    );
  }
}
