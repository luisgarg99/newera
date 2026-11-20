import { ensureDatabaseSchema } from "@/db/bootstrap";
import { getGuildDirectory, GUILD_REFRESH_COOLDOWN_MS, syncGuildDirectory } from "@/lib/guilds";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET() {
  try {
    await ensureDatabaseSchema();
    const directory = await getGuildDirectory();
    return Response.json(directory, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[grindhero] GET /api/guilds", err);
    return Response.json({ error: "No se pudo cargar la lista de gremios." }, { status: 500 });
  }
}

export async function POST() {
  try {
    const current = await getGuildDirectory();
    if (
      current.syncedAt &&
      Date.now() - Date.parse(current.syncedAt) < GUILD_REFRESH_COOLDOWN_MS
    ) {
      return Response.json(
        {
          status: "skipped",
          nextAllowedAt: new Date(
            Date.parse(current.syncedAt) + GUILD_REFRESH_COOLDOWN_MS,
          ).toISOString(),
          ...current,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    await syncGuildDirectory();
    const updated = await getGuildDirectory();
    return Response.json(
      { status: "success", ...updated },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("[grindhero] POST /api/guilds", err);
    return Response.json({ error: "No se pudo actualizar la lista de gremios." }, { status: 500 });
  }
}
