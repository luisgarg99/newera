import { ensureDatabaseSchema } from "@/db/bootstrap";
import { getDeathsReport, resolveDeathsWindow } from "@/lib/deaths";
import { resolveTimeZone } from "@/lib/stats";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await ensureDatabaseSchema();
    const { searchParams } = new URL(request.url);
    const windowKey = resolveDeathsWindow(searchParams.get("window"));
    const timeZone = await resolveTimeZone(searchParams.get("tz"));
    const report = await getDeathsReport(windowKey, timeZone);
    return Response.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[grindhero] GET /api/deaths", err);
    return Response.json(
      { error: "No se pudo cargar el registro de muertes." },
      { status: 500 },
    );
  }
}
