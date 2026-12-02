import {
  deleteDiscordWebhook,
  getDiscordStatus,
  saveAndTestDiscordWebhook,
  verifyDiscordAdminPassword,
} from "@/lib/discord";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    // Public status never exposes the webhook URL, messageId, or internal errors.
    const status = await getDiscordStatus({ includePrivate: false });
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
      action?: "verify" | "save";
      password?: string;
      webhookUrl?: string;
      guildId?: number;
      timeZone?: string;
      forceNewMessage?: boolean;
    };

    if (body.action === "verify") {
      const auth = await verifyDiscordAdminPassword(body.password);
      if (!auth.valid) {
        return Response.json(
          {
            ok: false,
            error: auth.needsInitialSetup
              ? "Define una contraseña de dueño de al menos 4 caracteres para estrenar el panel."
              : "Contraseña incorrecta. Solo el dueño de la página puede acceder.",
          },
          { status: 401, headers: { "Cache-Control": "no-store" } },
        );
      }
      const status = await getDiscordStatus({ includePrivate: true });
      return Response.json(
        { ok: true, status, needsInitialSetup: auth.needsInitialSetup },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const res = await saveAndTestDiscordWebhook(body);
    return Response.json(res, {
      status: res.unauthorized ? 401 : res.ok ? 200 : 400,
      headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("[grindhero] POST /api/discord", err);
    return Response.json(
      { error: "No se pudo sincronizar con Discord." },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { password?: string };
    const res = await deleteDiscordWebhook(body.password);
    return Response.json(res, {
      status: res.unauthorized ? 401 : 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("[grindhero] DELETE /api/discord", err);
    return Response.json(
      { error: "No se pudo desconectar el webhook de Discord." },
      { status: 500 },
    );
  }
}
