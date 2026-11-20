import { ensureDatabaseSchema } from "@/db/bootstrap";
import {
  getGuildActivityReport,
  resolveActivityWindow,
  triggerManualRadarScan,
} from "@/lib/guild-radar";
import { resolveTimeZone } from "@/lib/stats";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  try {
    await ensureDatabaseSchema();
    const { searchParams } = new URL(request.url);
    const windowKey = resolveActivityWindow(searchParams.get("window"));
    const timeZone = await resolveTimeZone(searchParams.get("tz"));
    const report = await getGuildActivityReport(windowKey, timeZone);
    return Response.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[grindhero] GET /api/guilds/activity", err);
    return Response.json(
      { error: "No se pudo cargar el monitor de actividad de gremios." },
      { status: 500 },
    );
  }
}

export async function POST() {
  try {
    await ensureDatabaseSchema();
    const result = await triggerManualRadarScan();
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[grindhero] POST /api/guilds/activity", err);
    return Response.json(
      { error: "No se pudo escanear la actividad de los gremios." },
      { status: 500 },
    );
  }
}
