"use client";

import { useCallback, useEffect, useState } from "react";
import type { DiscordStatus } from "@/lib/discord";
import { relativeTime } from "@/lib/format";
import type { OnlineGuild } from "@/lib/online";

type Props = {
  timeZone: string;
  now: number;
  guilds: OnlineGuild[];
};

const DEFAULT_GUILD_ID = 213; // NEW ERA

const controlClass =
  "h-11 w-full rounded-md border border-line bg-ink px-3 text-base text-fg placeholder:text-dim/80 transition-colors hover:border-dim/60";

export function DiscordSyncCard({ timeZone, now, guilds }: Props) {
  const [status, setStatus] = useState<DiscordStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [password, setPassword] = useState("");
  const [verifying, setVerifying] = useState(false);

  const [webhookInput, setWebhookInput] = useState("");
  const [guildId, setGuildId] = useState<number>(DEFAULT_GUILD_ID);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "warn";
    text: string;
  } | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/discord", { cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json()) as DiscordStatus;
      setStatus(body);
      if (body.configured) setGuildId(body.guildId);
    } catch {
      // Optional status fetch
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void loadStatus(), 0);
    return () => clearTimeout(first);
  }, [loadStatus]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setFeedback({
        tone: "warn",
        text: "Escribe tu contraseña de dueño para desbloquear el panel.",
      });
      return;
    }

    setVerifying(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/discord", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify", password }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: DiscordStatus;
        error?: string;
      } | null;

      if (!res.ok || !body?.ok) {
        setFeedback({
          tone: "warn",
          text: body?.error ?? "Contraseña incorrecta.",
        });
      } else {
        if (body.status) {
          setStatus(body.status);
          if (body.status.configured) setGuildId(body.status.guildId);
        }
        setUnlocked(true);
        setFeedback(null);
      }
    } catch {
      setFeedback({
        tone: "warn",
        text: "No se pudo verificar la contraseña.",
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleLock = () => {
    setUnlocked(false);
    setOpen(false);
    setPassword("");
    setWebhookInput("");
    setFeedback(null);
    void loadStatus();
  };

  const handleSave = async (forceNewMessage = false) => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/discord", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          password,
          webhookUrl: webhookInput.trim() || undefined,
          guildId,
          timeZone,
          forceNewMessage,
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        unauthorized?: boolean;
        status?: DiscordStatus;
        error?: string;
      } | null;

      if (body?.status) setStatus(body.status);
      if (res.status === 401 || body?.unauthorized) {
        setUnlocked(false);
      }

      if (!res.ok || !body?.ok) {
        setFeedback({
          tone: "warn",
          text: body?.error ?? "No se pudo enviar el panel al canal de Discord.",
        });
      } else {
        setWebhookInput("");
        setFeedback({
          tone: "ok",
          text: "Panel enviado a Discord. A partir de ahora ese mismo mensaje se actualizará solo cada 5 minutos.",
        });
      }
    } catch {
      setFeedback({
        tone: "warn",
        text: "Error de red al conectar con el servidor.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDisconnect = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/discord", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: DiscordStatus;
        error?: string;
      } | null;
      if (body?.status) setStatus(body.status);
      if (!res.ok || !body?.ok) {
        setFeedback({
          tone: "warn",
          text: body?.error ?? "No se pudo desconectar el webhook.",
        });
      } else {
        setFeedback({
          tone: "ok",
          text: "Webhook desconectado.",
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const guildOptions = [
    { id: DEFAULT_GUILD_ID, name: "NEW ERA (destacado)" },
    { id: 0, name: "Todo el servidor Endora (PvP)" },
    ...guilds
      .filter(
        (g): g is OnlineGuild & { id: number } =>
          g.id != null && g.id !== DEFAULT_GUILD_ID,
      )
      .map((g) => ({ id: g.id, name: g.name })),
  ];

  return (
    <section
      aria-labelledby="discord-sync-heading"
      className="mt-4 rounded-lg border border-line bg-panel p-4 sm:p-5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3
              id="discord-sync-heading"
              className="font-display text-base font-bold text-fg sm:text-lg"
            >
              Canal de Discord en vivo
            </h3>
            {status?.configured ? (
              <span className="rounded bg-gain/20 px-2 py-0.5 font-display text-xs font-semibold text-gain">
                Conectado · {status.guildName}
              </span>
            ) : (
              <span className="rounded border border-line bg-ink px-2 py-0.5 text-xs text-dim">
                Solo dueño
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-pretty text-dim sm:text-sm">
            {status?.configured ? (
              <>
                Sincronizando automáticamente cada 5 min la lista de jugadores en línea con el
                canal oficial de Discord
                {status.lastSentAt
                  ? ` · actualizado ${relativeTime(status.lastSentAt, now)}`
                  : ""}
                .
              </>
            ) : (
              "Sincronización automática de jugadores en línea con Discord (configuración reservada al dueño de la página)."
            )}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {unlocked ? (
            <>
              {status?.configured && (
                <button
                  type="button"
                  onClick={() => void handleSave(false)}
                  disabled={saving}
                  className="inline-flex min-h-10 items-center rounded-md bg-gold px-3.5 font-display text-xs font-semibold text-ink transition-colors hover:bg-[#f3c466] disabled:opacity-60 sm:text-sm"
                >
                  {saving ? "Enviando…" : "Actualizar Discord ahora"}
                </button>
              )}
              <button
                type="button"
                onClick={handleLock}
                className="inline-flex min-h-10 items-center rounded-md border border-line bg-ink px-3.5 text-xs font-medium text-fg transition-colors hover:bg-raised sm:text-sm"
              >
                Bloquear panel
              </button>
            </>
          ) : (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => {
                setOpen((o) => !o);
                setFeedback(null);
              }}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-line bg-ink px-3.5 text-xs font-medium text-fg transition-colors hover:bg-raised sm:text-sm"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                fill="currentColor"
                className="size-3.5 text-gold"
              >
                <path
                  fillRule="evenodd"
                  d="M10 1a4.5 4.5 0 0 0-4.5 4.5V9H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-.5V5.5A4.5 4.5 0 0 0 10 1Zm3 8V5.5a3 3 0 1 0-6 0V9h6Z"
                  clipRule="evenodd"
                />
              </svg>
              {open ? "Cerrar acceso" : "Acceso dueño"}
            </button>
          )}
        </div>
      </div>

      {/* Password gate when locked */}
      {open && !unlocked && (
        <form
          onSubmit={(e) => void handleUnlock(e)}
          className="mt-4 border-t border-line/70 pt-4"
        >
          <p className="text-xs text-dim sm:text-sm">
            {status?.passwordRequired
              ? "Introduce tu contraseña de administrador (tu clave CRON_SECRET o ADMIN_PASSWORD de Vercel) para desbloquear la configuración del Webhook:"
              : "Define tu contraseña de dueño (mínimo 4 caracteres) o usa tu clave CRON_SECRET de Vercel para proteger este panel:"}
          </p>
          <div className="mt-3 flex flex-col gap-2.5 sm:max-w-md sm:flex-row">
            <label htmlFor="discord-admin-password" className="sr-only">
              Contraseña del dueño
            </label>
            <input
              id="discord-admin-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Contraseña de dueño…"
              autoComplete="current-password"
              className={controlClass}
            />
            <button
              type="submit"
              disabled={verifying}
              className="h-11 shrink-0 rounded-md bg-gold px-4 font-display text-sm font-semibold text-ink transition-colors hover:bg-[#f3c466] disabled:opacity-60"
            >
              {verifying ? "Verificando…" : "Desbloquear"}
            </button>
          </div>

          {feedback && (
            <p
              role="status"
              className={`mt-3 rounded-md border px-3.5 py-2.5 text-xs sm:text-sm ${
                feedback.tone === "warn"
                  ? "border-loss/50 text-loss"
                  : "border-gain/40 text-gain"
              }`}
            >
              {feedback.text}
            </p>
          )}
        </form>
      )}

      {/* Unlocked configuration form */}
      {unlocked && (
        <div className="mt-4 border-t border-line/70 pt-4">
          <ol className="list-decimal space-y-1 pl-5 text-xs text-dim sm:text-sm">
            <li>
              En Discord, entra al canal donde quieras el panel (ej.{" "}
              <strong className="text-fg">#jugadores-en-linea</strong>) y pulsa la rueda{" "}
              <strong className="text-fg">Editar canal → Integraciones → Webhooks</strong>.
            </li>
            <li>
              Pulsa <strong className="text-fg">Nuevo webhook</strong>, dale un nombre y pulsa{" "}
              <strong className="text-fg">Copiar URL de webhook</strong>.
            </li>
            <li>
              Pega la URL abajo, elige tu gremio y pulsa{" "}
              <strong className="text-fg">Guardar y enviar panel</strong>. El bot editará siempre
              ese mismo mensaje cada 5 min para no llenar el canal de mensajes nuevos.
            </li>
          </ol>

          <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_15rem_auto]">
            <div>
              <label htmlFor="discord-webhook-url" className="sr-only">
                URL del Webhook de Discord
              </label>
              <input
                id="discord-webhook-url"
                type="url"
                value={webhookInput}
                onChange={(e) => setWebhookInput(e.target.value)}
                placeholder={
                  status?.maskedWebhook
                    ? `Activo: ${status.maskedWebhook} (pega otro para cambiarlo)`
                    : "https://discord.com/api/webhooks/..."
                }
                autoComplete="off"
                spellCheck={false}
                className={controlClass}
              />
            </div>

            <div>
              <label htmlFor="discord-guild-select" className="sr-only">
                Gremio a destacar en Discord
              </label>
              <select
                id="discord-guild-select"
                value={guildId}
                onChange={(e) => setGuildId(Number(e.target.value))}
                className={controlClass}
              >
                {guildOptions.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => void handleSave(false)}
              disabled={saving}
              className="h-11 rounded-md bg-gold px-4 font-display text-sm font-semibold whitespace-nowrap text-ink transition-colors hover:bg-[#f3c466] disabled:opacity-60"
            >
              {saving ? "Conectando…" : "Guardar y enviar panel"}
            </button>
          </div>

          {status?.configured && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-dim">
              <span>
                Webhook activo: <code className="text-fg">{status.maskedWebhook}</code>
                {status.lastError && (
                  <span className="ml-2 text-loss">· Error: {status.lastError}</span>
                )}
              </span>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => void handleSave(true)}
                  disabled={saving}
                  className="text-gold underline underline-offset-4 hover:opacity-90"
                >
                  Publicar mensaje nuevo
                </button>
                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  disabled={saving}
                  className="text-loss underline underline-offset-4 hover:opacity-90"
                >
                  Desconectar
                </button>
              </div>
            </div>
          )}

          {feedback && (
            <p
              role="status"
              className={`mt-3 rounded-md border px-3.5 py-2.5 text-xs sm:text-sm ${
                feedback.tone === "warn"
                  ? "border-loss/50 text-loss"
                  : "border-gain/40 text-gain"
              }`}
            >
              {feedback.text}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
