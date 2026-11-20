import { classifyDatabaseError } from "@/db";
import { getCronStatus } from "@/lib/cron-log";

export const dynamic = "force-dynamic";

/** Public, secret-free summary of recent /api/cron calls (for the page header). */
export async function GET() {
  try {
    const status = await getCronStatus();
    return Response.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (classifyDatabaseError(err)) {
      return Response.json({ error: "Sin base de datos" }, { status: 503 });
    }
    console.error("[grindhero] GET /api/cron/status", err);
    return Response.json({ error: "No se pudo leer el estado del cron" }, { status: 500 });
  }
}
