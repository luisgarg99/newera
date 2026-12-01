import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { ensureDatabaseSchema } from "@/db/bootstrap";
import { discordWebhooks, guilds } from "@/db/schema";
import { className as classLabel, formatDuration, formatNumber } from "@/lib/format";
import { DEFAULT_GUILD_ID } from "@/lib/grindhero";
import { getOnlineReport } from "@/lib/online";
import { resolveTimeZone } from "@/lib/stats";

const WEBHOOK_REGEX =
  /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/(\d{15,22})\/([A-Za-z0-9_-]{20,})/i;

export type DiscordStatus = {
  configured: boolean;
  source: "database" | "env" | null;
  guildId: number;
  guildName: string;
  timeZone: string;
  maskedWebhook: string | null;
  messageId: string | null;
  enabled: boolean;
  lastSentAt: string | null;
  lastError: string | null;
};

export function normalizeDiscordWebhookUrl(raw: string): string | null {
  const trimmed = raw.trim();
  const match = WEBHOOK_REGEX.exec(trimmed);
  if (!match) return null;
  return `https://discord.com/api/webhooks/${match[1]}/${match[2]}`;
}

export function maskWebhookUrl(url: string): string {
  const match = WEBHOOK_REGEX.exec(url);
  if (!match) return "https://discord.com/api/webhooks/•••";
  const id = match[1];
  const token = match[2];
  return `https://discord.com/api/webhooks/${id.slice(0, 6)}…/${token.slice(0, 4)}••••`;
}

async function resolveGuildName(guildId: number): Promise<string> {
  if (guildId === 0) return "Todo el servidor Endora (PvP)";
  const [row] = await db
    .select({ name: guilds.name })
    .from(guilds)
    .where(eq(guilds.guildId, guildId))
    .limit(1);
  if (row?.name) return row.name;
  return guildId === DEFAULT_GUILD_ID ? "NEW ERA" : `Gremio #${guildId}`;
}

/**
 * Ensures that if DISCORD_WEBHOOK_URL is set in environment variables and
 * the table is empty, it is seeded automatically.
 */
async function getOrSeedConfig() {
  await ensureDatabaseSchema();
  const [existing] = await db
    .select()
    .from(discordWebhooks)
    .orderBy(desc(discordWebhooks.id))
    .limit(1);

  if (existing) return existing;

  const envUrl = process.env.DISCORD_WEBHOOK_URL
    ? normalizeDiscordWebhookUrl(process.env.DISCORD_WEBHOOK_URL)
    : null;
  if (!envUrl) return null;

  const envGuildId = Number(process.env.DISCORD_GUILD_ID ?? DEFAULT_GUILD_ID);
  const [inserted] = await db
    .insert(discordWebhooks)
    .values({
      guildId: Number.isInteger(envGuildId) && envGuildId >= 0 ? envGuildId : DEFAULT_GUILD_ID,
      webhookUrl: envUrl,
      timeZone: process.env.DISCORD_TIMEZONE || "America/Mexico_City",
      enabled: true,
      updatedAt: new Date(),
    })
    .returning();

  return inserted ?? null;
}

export async function getDiscordStatus(): Promise<DiscordStatus> {
  const row = await getOrSeedConfig();
  if (!row) {
    return {
      configured: false,
      source: null,
      guildId: DEFAULT_GUILD_ID,
      guildName: "NEW ERA",
      timeZone: "America/Mexico_City",
      maskedWebhook: null,
      messageId: null,
      enabled: false,
      lastSentAt: null,
      lastError: null,
    };
  }

  const guildName = await resolveGuildName(row.guildId);
  return {
    configured: true,
    source: process.env.DISCORD_WEBHOOK_URL ? "env" : "database",
    guildId: row.guildId,
    guildName,
    timeZone: row.timeZone,
    maskedWebhook: maskWebhookUrl(row.webhookUrl),
    messageId: row.messageId,
    enabled: row.enabled,
    lastSentAt: row.lastSentAt ? row.lastSentAt.toISOString() : null,
    lastError: row.lastError,
  };
}

/**
 * Builds the Discord Embed payload showing online players for the chosen guild
 * and the overall Endora (PvP) server summary.
 */
async function buildOnlineDiscordPayload(guildId: number, timeZone: string) {
  const [report, guildName] = await Promise.all([
    getOnlineReport(timeZone),
    resolveGuildName(guildId),
  ]);

  const allOnline = report.players.filter((p) => p.online);
  const guildPlayers =
    guildId > 0
      ? report.players.filter((p) => p.guildId === guildId)
      : report.players;
  const guildOnline = guildPlayers
    .filter((p) => p.online)
    .sort(
      (a, b) =>
        b.secondsToday - a.secondsToday ||
        (b.sessionSeconds ?? 0) - (a.sessionSeconds ?? 0) ||
        b.level - a.level,
    );

  const formatPlayerLine = (
    p: (typeof report.players)[number],
    includeGuild: boolean,
  ) => {
    const ses =
      p.sessionSeconds && p.sessionSeconds >= 60
        ? `sesión ${formatDuration(p.sessionSeconds)}`
        : "recién conectado";
    const today =
      p.secondsToday > 0 ? ` · hoy **${formatDuration(p.secondsToday)}**` : "";
    const gTag = includeGuild && p.guildName ? ` [${p.guildName}]` : "";
    return `🟢 **${p.name}**${gTag} (${classLabel(p.classId)} Nv. ${formatNumber(p.level)}) — ${ses}${today}`;
  };

  const fields: Array<{ name: string; value: string; inline?: boolean }> = [];

  if (guildId > 0) {
    const lines = guildOnline.slice(0, 15).map((p) => formatPlayerLine(p, false));
    if (guildOnline.length > 15) {
      lines.push(`*…y ${guildOnline.length - 15} miembros más en línea.*`);
    }
    fields.push({
      name: `🛡️ ${guildName} en línea ahora (${guildOnline.length})`,
      value:
        lines.length > 0
          ? lines.join("\n").slice(0, 1020)
          : "Ningún miembro del gremio aparece en línea en esta lectura.",
      inline: false,
    });

    // Top 5 guild members with most hours played today
    const guildTopToday = guildPlayers
      .filter((p) => p.secondsToday > 0)
      .slice(0, 5);
    if (guildTopToday.length > 0) {
      fields.push({
        name: `⏱️ Más horas jugadas hoy en ${guildName}`,
        value: guildTopToday
          .map(
            (p, i) =>
              `**${i + 1}.** ${p.name} — **${formatDuration(p.secondsToday)}** ${
                p.online ? "🟢" : "⚫"
              }`,
          )
          .join("\n")
          .slice(0, 1020),
        inline: false,
      });
    }
  } else {
    const lines = allOnline.slice(0, 15).map((p) => formatPlayerLine(p, true));
    if (allOnline.length > 15) {
      lines.push(`*…y ${allOnline.length - 15} jugadores más en línea.*`);
    }
    fields.push({
      name: `🟢 Jugadores en línea en Endora PvP (${allOnline.length})`,
      value:
        lines.length > 0
          ? lines.join("\n").slice(0, 1020)
          : "Nadie conectado en la última lectura.",
      inline: false,
    });
  }

  // Server guilds summary
  const topGuildsOnline = report.guilds.filter((g) => g.online > 0).slice(0, 7);
  if (topGuildsOnline.length > 0) {
    fields.push({
      name: `🌐 Conectados por gremio (${report.summary.onlineNow} en el servidor)`,
      value: topGuildsOnline
        .map((g) => `**${g.name}:** ${g.online}`)
        .join(" · ")
        .slice(0, 1020),
      inline: false,
    });
  }

  return {
    username: "Monitor Grind Hero PvP",
    embeds: [
      {
        title:
          guildId > 0
            ? `🟢 ${guildName} — Jugadores en línea · Endora (PvP)`
            : "🟢 Jugadores en línea · Endora (PvP)",
        description:
          guildId > 0
            ? `Estado en vivo de **${guildName}** (${guildOnline.length} en línea) y del servidor **Endora (PvP)** (${report.summary.onlineNow} conectados · ${report.summary.playedToday} jugaron hoy).`
            : `Hay **${report.summary.onlineNow}** jugadores en línea ahora mismo y **${report.summary.playedToday}** han jugado hoy en **Endora (PvP)**.`,
        color: guildOnline.length > 0 ? 0x62d391 : 0xe9b44c,
        fields,
        footer: {
          text: `Se actualiza solo cada 5 min · Zona horaria: ${timeZone}`,
        },
        timestamp: report.tracking.lastScanAt ?? new Date().toISOString(),
      },
    ],
  };
}

/**
 * Posts or edits the live online board message in Discord.
 * If `messageId` exists, edits it in place (`PATCH`) so the channel never gets
 * spammed; if the message was deleted (`404`), creates a new one (`POST ?wait=true`).
 */
export async function syncDiscordOnlineBoard(options?: {
  forceNewMessage?: boolean;
}): Promise<{ ok: boolean; messageId: string | null; error?: string }> {
  const row = await getOrSeedConfig();
  if (!row || !row.enabled) {
    return { ok: false, messageId: null, error: "No hay ningún webhook activo." };
  }

  try {
    const payload = await buildOnlineDiscordPayload(row.guildId, row.timeZone);
    let messageId = options?.forceNewMessage ? null : row.messageId;

    if (messageId) {
      const patchRes = await fetch(`${row.webhookUrl}/messages/${messageId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12_000),
      });

      if (patchRes.status === 404) {
        // Message was deleted in Discord: fall through to create a fresh one.
        messageId = null;
      } else if (!patchRes.ok) {
        const text = await patchRes.text().catch(() => "");
        throw new Error(
          `Discord respondió ${patchRes.status}${text ? `: ${text.slice(0, 120)}` : ""}`,
        );
      }
    }

    if (!messageId) {
      const postRes = await fetch(`${row.webhookUrl}?wait=true`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12_000),
      });

      if (!postRes.ok) {
        const text = await postRes.text().catch(() => "");
        throw new Error(
          `Discord respondió ${postRes.status}${text ? `: ${text.slice(0, 120)}` : ""}`,
        );
      }

      const created = (await postRes.json().catch(() => null)) as { id?: string } | null;
      messageId = created?.id ? String(created.id) : null;
    }

    const now = new Date();
    await db
      .update(discordWebhooks)
      .set({
        messageId,
        lastSentAt: now,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(discordWebhooks.id, row.id));

    return { ok: true, messageId };
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    await db
      .update(discordWebhooks)
      .set({
        lastError: message,
        updatedAt: new Date(),
      })
      .where(eq(discordWebhooks.id, row.id))
      .catch(() => undefined);
    return { ok: false, messageId: row.messageId, error: message };
  }
}

export async function saveAndTestDiscordWebhook(input: {
  webhookUrl?: string;
  guildId?: number;
  timeZone?: string;
  forceNewMessage?: boolean;
}): Promise<{ ok: boolean; status: DiscordStatus; error?: string }> {
  await ensureDatabaseSchema();
  const existing = await getOrSeedConfig();

  const resolvedTz = await resolveTimeZone(
    input.timeZone ?? existing?.timeZone ?? "America/Mexico_City",
  );
  const guildId =
    input.guildId != null && Number.isInteger(input.guildId) && input.guildId >= 0
      ? input.guildId
      : (existing?.guildId ?? DEFAULT_GUILD_ID);

  let cleanUrl = existing?.webhookUrl ?? null;
  let urlChanged = false;

  if (input.webhookUrl && input.webhookUrl.trim() !== "") {
    const parsed = normalizeDiscordWebhookUrl(input.webhookUrl);
    if (!parsed) {
      return {
        ok: false,
        status: await getDiscordStatus(),
        error:
          "La URL no es un Webhook válido de Discord. Debe empezar por https://discord.com/api/webhooks/...",
      };
    }
    urlChanged = parsed !== existing?.webhookUrl;
    cleanUrl = parsed;
  }

  if (!cleanUrl) {
    return {
      ok: false,
      status: await getDiscordStatus(),
      error: "Pega primero la URL del Webhook de tu canal de Discord.",
    };
  }

  const now = new Date();
  if (existing) {
    await db
      .update(discordWebhooks)
      .set({
        webhookUrl: cleanUrl,
        guildId,
        timeZone: resolvedTz,
        messageId: urlChanged ? null : existing.messageId,
        enabled: true,
        updatedAt: now,
      })
      .where(eq(discordWebhooks.id, existing.id));
  } else {
    await db.insert(discordWebhooks).values({
      webhookUrl: cleanUrl,
      guildId,
      timeZone: resolvedTz,
      enabled: true,
      updatedAt: now,
    });
  }

  const syncRes = await syncDiscordOnlineBoard({
    forceNewMessage: Boolean(input.forceNewMessage || urlChanged),
  });
  const status = await getDiscordStatus();

  return {
    ok: syncRes.ok,
    status,
    error: syncRes.error,
  };
}

export async function deleteDiscordWebhook(): Promise<DiscordStatus> {
  await ensureDatabaseSchema();
  await db.delete(discordWebhooks);
  return getDiscordStatus();
}
