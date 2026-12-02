import { createHash, timingSafeEqual } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { ensureDatabaseSchema } from "@/db/bootstrap";
import { discordWebhooks, guilds } from "@/db/schema";
import { className as classLabel } from "@/lib/format";
import { DEFAULT_GUILD_ID } from "@/lib/grindhero";
import { getOnlineReport } from "@/lib/online";
import { resolveTimeZone } from "@/lib/stats";

const WEBHOOK_REGEX =
  /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/(\d{15,22})\/([A-Za-z0-9_-]{20,})/i;

export type DiscordStatus = {
  configured: boolean;
  /** Whether an admin password is already configured via env or DB. */
  passwordRequired: boolean;
  guildId: number;
  guildName: string;
  timeZone: string;
  maskedWebhook: string | null;
  messageId: string | null;
  enabled: boolean;
  lastSentAt: string | null;
  lastError: string | null;
};

function sha256Hex(value: string): string {
  return createHash("sha256").update(value.trim(), "utf8").digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
  } catch {
    return false;
  }
}

function envAdminHashes(): string[] {
  const candidates = [
    process.env.ADMIN_PASSWORD,
    process.env.DISCORD_ADMIN_PASSWORD,
    process.env.CRON_SECRET,
  ]
    .map((v) => v?.trim())
    .filter((v): v is string => Boolean(v && v.length > 0));
  return candidates.map(sha256Hex);
}

/**
 * Verifies the owner's password against ADMIN_PASSWORD / CRON_SECRET env vars
 * or the stored `password_hash` in PostgreSQL.
 */
export async function verifyDiscordAdminPassword(
  candidate: string | undefined | null,
): Promise<{ valid: boolean; needsInitialSetup: boolean }> {
  const trimmed = (candidate ?? "").trim();
  const envHashes = envAdminHashes();
  const row = await getOrSeedConfig();
  const dbHash = row?.passwordHash ?? null;

  if (envHashes.length === 0 && !dbHash) {
    // No password exists yet: require the owner to provide a non-empty password to set it up.
    return { valid: trimmed.length >= 4, needsInitialSetup: true };
  }

  if (!trimmed) {
    return { valid: false, needsInitialSetup: false };
  }

  const candHash = sha256Hex(trimmed);
  for (const h of envHashes) {
    if (safeEqualHex(candHash, h)) return { valid: true, needsInitialSetup: false };
  }
  if (dbHash && safeEqualHex(candHash, dbHash)) {
    return { valid: true, needsInitialSetup: false };
  }

  return { valid: false, needsInitialSetup: false };
}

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

export async function getDiscordStatus(options?: {
  includePrivate?: boolean;
}): Promise<DiscordStatus> {
  const row = await getOrSeedConfig();
  const hasEnvPass = envAdminHashes().length > 0;
  const passwordRequired = hasEnvPass || Boolean(row?.passwordHash);

  if (!row || !row.webhookUrl) {
    return {
      configured: false,
      passwordRequired,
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
    passwordRequired,
    guildId: row.guildId,
    guildName,
    timeZone: row.timeZone,
    maskedWebhook: options?.includePrivate ? maskWebhookUrl(row.webhookUrl) : null,
    messageId: options?.includePrivate ? row.messageId : null,
    enabled: row.enabled,
    lastSentAt: row.lastSentAt ? row.lastSentAt.toISOString() : null,
    lastError: options?.includePrivate ? row.lastError : null,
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

  const shortPlayTime = (seconds: number): string => {
    const s = Math.max(0, Math.round(seconds));
    if (s < 60) return "<1m";
    const mins = Math.floor(s / 60);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h === 0) return `${m}m`;
    return m === 0 ? `${h}h` : `${h}h ${String(m).padStart(2, "0")}m`;
  };

  // Single-line compact member row (~36–44 chars) that never wraps in Discord:
  // > `Nv.681` **Nombre** · Guardabosques · `1h 25m`
  const formatPlayerLine = (p: (typeof report.players)[number]) => {
    const activeSecs = Math.max(p.secondsToday, p.sessionSeconds ?? 0);
    const timeTag = shortPlayTime(activeSecs);
    return `> \`Nv.${p.level}\` **${p.name}** · ${classLabel(p.classId)} · \`${timeTag}\``;
  };

  const formatClanHeader = (icon: string, name: string, count: number) =>
    `\u200b\n${icon} ━━ 【 ${name.toUpperCase()} 】 · ${count} EN LÍNEA ━━`;

  const fitLines = (lines: string[], maxChars = 980): string => {
    const out: string[] = [];
    let len = 0;
    for (let i = 0; i < lines.length; i++) {
      const next = lines[i];
      if (len + next.length + 1 > maxChars) {
        const remaining = lines.length - i;
        out.push(`> *…y ${remaining} más en línea.*`);
        break;
      }
      out.push(next);
      len += next.length + 1;
    }
    return out.join("\n");
  };

  const fields: Array<{ name: string; value: string; inline?: boolean }> = [];

  // 1. Highlighted guild first (e.g. NEW ERA) when guildId > 0
  if (guildId > 0) {
    const lines = guildOnline.map((p) => formatPlayerLine(p));
    fields.push({
      name: formatClanHeader("🛡️", guildName, guildOnline.length),
      value:
        lines.length > 0
          ? fitLines(lines)
          : "> *Ningún miembro en línea en esta lectura.*",
      inline: false,
    });
  }

  // 2. Group all other online players by their guild (largest online count first)
  const otherOnline =
    guildId > 0
      ? allOnline.filter((p) => p.guildId !== guildId)
      : allOnline;

  const byOtherGuild = new Map<
    string,
    { id: number | null; name: string; players: typeof allOnline }
  >();

  for (const p of otherOnline) {
    const key = p.guildId != null ? String(p.guildId) : "none";
    let group = byOtherGuild.get(key);
    if (!group) {
      group = {
        id: p.guildId,
        name: p.guildName ?? "Sin gremio",
        players: [],
      };
      byOtherGuild.set(key, group);
    }
    group.players.push(p);
  }

  const sortedOtherGuilds = [...byOtherGuild.values()].sort((a, b) => {
    // Keep named guilds ahead of "Sin gremio", then sort by online count desc
    if ((a.id != null) !== (b.id != null)) return a.id != null ? -1 : 1;
    return (
      b.players.length - a.players.length ||
      a.name.localeCompare(b.name, "es")
    );
  });

  if (sortedOtherGuilds.length === 0) {
    fields.push({
      name: formatClanHeader("⚔️", "Otros gremios", 0),
      value: "> *Ningún jugador de otros gremios en línea.*",
      inline: false,
    });
  } else {
    const MAX_RIVAL_FIELDS = 14;
    const directGuilds = sortedOtherGuilds.slice(0, MAX_RIVAL_FIELDS);
    const overflowGuilds = sortedOtherGuilds.slice(MAX_RIVAL_FIELDS);

    for (const g of directGuilds) {
      const icon = g.id != null ? "⚔️" : "👤";
      const lines = g.players
        .sort(
          (a, b) =>
            b.level - a.level || b.secondsToday - a.secondsToday,
        )
        .map((p) => formatPlayerLine(p));
      fields.push({
        name: formatClanHeader(icon, g.name, g.players.length),
        value: fitLines(lines),
        inline: false,
      });
    }

    if (overflowGuilds.length > 0) {
      const extraCount = overflowGuilds.reduce((s, g) => s + g.players.length, 0);
      const extraLines = overflowGuilds.flatMap((g) =>
        g.players.map(
          (p) =>
            `> \`Nv.${p.level}\` **[${g.name}] ${p.name}** · ${classLabel(p.classId)} · \`${shortPlayTime(Math.max(p.secondsToday, p.sessionSeconds ?? 0))}\``,
        ),
      );
      fields.push({
        name: formatClanHeader("🌐", "Otros gremios", extraCount),
        value: fitLines(extraLines),
        inline: false,
      });
    }
  }

  return {
    username: "Monitor Grind Hero PvP",
    embeds: [
      {
        title: `🟢 Jugadores en línea por gremio · Endora (PvP)`,
        description:
          guildId > 0
            ? `**${report.summary.onlineNow}** jugadores en línea en el servidor (**${guildOnline.length}** de **${guildName}** y **${otherOnline.length}** de otros gremios) · **${report.summary.playedToday}** han jugado hoy.`
            : `**${report.summary.onlineNow}** jugadores en línea ahora mismo repartidos en **${sortedOtherGuilds.length}** gremios · **${report.summary.playedToday}** han jugado hoy.`,
        color: guildOnline.length > 0 ? 0x62d391 : 0xe9b44c,
        fields,
        footer: {
          text: `Se actualiza solo cada 5 min en este mismo mensaje · Zona horaria: ${timeZone}`,
        },
        timestamp: report.tracking.lastScanAt ?? new Date().toISOString(),
      },
    ],
  };
}

/**
 * Posts or edits the live online board message in Discord.
 */
export async function syncDiscordOnlineBoard(options?: {
  forceNewMessage?: boolean;
}): Promise<{ ok: boolean; messageId: string | null; error?: string }> {
  const row = await getOrSeedConfig();
  if (!row || !row.enabled || !row.webhookUrl) {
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
  password?: string;
  webhookUrl?: string;
  guildId?: number;
  timeZone?: string;
  forceNewMessage?: boolean;
}): Promise<{ ok: boolean; unauthorized?: boolean; status: DiscordStatus; error?: string }> {
  await ensureDatabaseSchema();
  const auth = await verifyDiscordAdminPassword(input.password);
  if (!auth.valid) {
    return {
      ok: false,
      unauthorized: true,
      status: await getDiscordStatus({ includePrivate: false }),
      error: auth.needsInitialSetup
        ? "Define una contraseña de dueño de al menos 4 caracteres."
        : "Contraseña de dueño incorrecta.",
    };
  }

  const existing = await getOrSeedConfig();
  const newPasswordHash =
    auth.needsInitialSetup && input.password
      ? sha256Hex(input.password)
      : (existing?.passwordHash ?? null);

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
        status: await getDiscordStatus({ includePrivate: true }),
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
      status: await getDiscordStatus({ includePrivate: true }),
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
        passwordHash: newPasswordHash,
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
      passwordHash: newPasswordHash,
      enabled: true,
      updatedAt: now,
    });
  }

  const syncRes = await syncDiscordOnlineBoard({
    forceNewMessage: Boolean(input.forceNewMessage || urlChanged),
  });
  const status = await getDiscordStatus({ includePrivate: true });

  return {
    ok: syncRes.ok,
    status,
    error: syncRes.error,
  };
}

export async function deleteDiscordWebhook(
  password: string | undefined,
): Promise<{ ok: boolean; unauthorized?: boolean; status: DiscordStatus; error?: string }> {
  await ensureDatabaseSchema();
  const auth = await verifyDiscordAdminPassword(password);
  if (!auth.valid) {
    return {
      ok: false,
      unauthorized: true,
      status: await getDiscordStatus({ includePrivate: false }),
      error: "Contraseña de dueño incorrecta.",
    };
  }

  await db.delete(discordWebhooks);
  return {
    ok: true,
    status: await getDiscordStatus({ includePrivate: true }),
  };
}
