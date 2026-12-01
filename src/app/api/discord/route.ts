import {
  deleteDiscordWebhook,
  getDiscordStatus,
  saveAndTestDiscordWebhook,
} from "@/lib/discord";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const status = await getDiscordStatus();
    return Response.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[grindhero] GET /api/discord", err);
    return Response.json(
      { error: "No se pudo consultar el estado de Discord." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      webhookUrl?: string;
      guildId?: number;
      timeZone?: string;
      forceNewMessage?: boolean;
    };
    const res = await saveAndTestDiscordWebhook(body);
    return Response.json(res, {
      status: res.ok ? 200 : 400,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("[grindhero] POST /api/discord", err);
    return Response.json(
      { error: "No se pudo sincronizar con Discord." },
      { status: 500 },
    );
  }
}

export async function DELETE() {
  try {
    const status = await deleteDiscordWebhook();
    return Response.json({ ok: true, status }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[grindhero] DELETE /api/discord", err);
    return Response.json(
      { error: "No se pudo desconectar el webhook de Discord." },
      { status: 500 },
    );
  }
}
