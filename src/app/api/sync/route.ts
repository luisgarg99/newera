import { requestSync } from "@/lib/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Manual refresh. Starts a scan in the background (or reports why not); the
 * cooldown inside requestSync makes this safe to expose publicly.
 */
export async function POST() {
  try {
    const result = await requestSync();
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[grindhero] /api/sync", err);
    return Response.json({ error: "No se pudo iniciar la actualización." }, { status: 500 });
  }
}
