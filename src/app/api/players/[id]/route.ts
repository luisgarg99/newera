import { getPlayerBuckets, resolveTimeZone } from "@/lib/stats";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) {
    return Response.json({ error: "Jugador no válido." }, { status: 400 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const timeZone = await resolveTimeZone(searchParams.get("tz"));
    const [hours, days] = await Promise.all([
      getPlayerBuckets(Number(id), timeZone, "hour", 24),
      getPlayerBuckets(Number(id), timeZone, "day", 30),
    ]);
    return Response.json({ timeZone, hours, days }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[grindhero] /api/players", err);
    return Response.json({ error: "No se pudo cargar el historial." }, { status: 500 });
  }
}
