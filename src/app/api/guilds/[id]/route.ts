import { GuildNotFoundError } from "@/lib/grindhero";
import { getGuildReport, refreshGuildRoster } from "@/lib/guilds";
import { resolveTimeZone } from "@/lib/stats";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) {
    return Response.json({ error: "Gremio no válido." }, { status: 400 });
  }

  try {
    const { ensureDatabaseSchema } = await import("@/db/bootstrap");
    await ensureDatabaseSchema();
    const { searchParams } = new URL(request.url);
    const timeZone = await resolveTimeZone(searchParams.get("tz"));
    const report = await getGuildReport(Number(id), timeZone);
    return Response.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof GuildNotFoundError) {
      return Response.json({ error: err.message }, { status: 404 });
    }
    console.error("[grindhero] GET /api/guilds/[id]", err);
    return Response.json(
      { error: "No se pudo cargar el ranking del gremio." },
      { status: 500 },
    );
  }
}

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) {
    return Response.json({ error: "Gremio no válido." }, { status: 400 });
  }

  try {
    const result = await refreshGuildRoster(Number(id));
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof GuildNotFoundError) {
      return Response.json({ error: err.message }, { status: 404 });
    }
    console.error("[grindhero] POST /api/guilds/[id]", err);
    return Response.json(
      { error: "No se pudo actualizar la plantilla del gremio." },
      { status: 500 },
    );
  }
}
