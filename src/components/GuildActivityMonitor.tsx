"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  className as classLabel,
  formatClock,
  formatCompact,
  formatDateTime,
  formatGain,
  formatNumber,
  gainTone,
  guildRoleName,
  normalize,
  relativeTime,
} from "@/lib/format";
import type {
  ActivityWindow,
  GuildActivityReport,
  GuildGrowthRow,
  GuildMovementEvent,
} from "@/lib/guild-radar";
import type { GuildDirectoryItem } from "@/lib/guilds";
import type { PlayerRow } from "@/lib/stats";

const DEFAULT_GUILD_ID = 213; // NEW ERA
const PAGE_SIZE = 40;
const POLL_IDLE_MS = 30_000;
const POLL_SCANNING_MS = 4_000;

type EventFilter = "all" | "transfer" | "join" | "leave" | "heavy";
type GrowthTab = "growing" | "leaving" | "all";
type Notice = { tone: "ok" | "warn"; text: string };

const WINDOW_LABELS: Record<ActivityWindow, string> = {
  "24h": "Últimas 24 h",
  "7d": "7 días",
  "30d": "30 días",
};

const controlClass =
  "h-11 w-full rounded-md border border-line bg-panel px-3 text-base text-fg placeholder:text-dim/80 transition-colors hover:border-dim/60";

const thBase =
  "sticky top-0 z-10 border-b border-line bg-ink px-3 py-3 font-medium whitespace-nowrap";

const pagerClass =
  "h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent";

type Props = {
  timeZone: string;
  now: number;
  directory: GuildDirectoryItem[] | null;
  initialFilterGuildId?: number | null;
  onInspectGuild: (guildId: number) => void;
  onSelectPlayer: (player: PlayerRow) => void;
};

function eventPlayerToRow(ev: GuildMovementEvent): PlayerRow {
  const p = ev.player;
  return {
    id: p.id,
    rank: p.rank ?? 0,
    name: p.name,
    classId: p.classId ?? 0,
    level: p.level,
    exp: p.exp ?? 0,
    lastSeenAt: p.lastSeenAt,
    perHour: p.perHour ?? 0,
    active: p.active,
    day: p.day ?? 0,
    week: p.week ?? 0,
    month: p.month ?? 0,
    trackedSince: p.trackedSince,
  };
}

export function GuildActivityMonitor({
  timeZone,
  now,
  directory,
  initialFilterGuildId = null,
  onInspectGuild,
  onSelectPlayer,
}: Props) {
  const [windowKey, setWindowKey] = useState<ActivityWindow>("7d");
  const [report, setReport] = useState<GuildActivityReport | null>(null);
  const [loadError, setLoadError] = useState(false);

  const [growthTab, setGrowthTab] = useState<GrowthTab>("growing");
  const [showAllGuilds, setShowAllGuilds] = useState(false);

  const [search, setSearch] = useState("");
  const [eventFilter, setEventFilter] = useState<EventFilter>("all");
  const [guildFilter, setGuildFilter] = useState<string>(
    initialFilterGuildId ? String(initialFilterGuildId) : "all",
  );
  const [page, setPage] = useState(1);

  const [scanningManual, setScanningManual] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const feedTopRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/guilds/activity?window=${windowKey}&tz=${encodeURIComponent(timeZone)}`,
        { cache: "no-store" },
      );
      if (!res.ok) throw new Error(String(res.status));
      const next = (await res.json()) as GuildActivityReport;
      setReport(next);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [windowKey, timeZone]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load]);

  const radarIncomplete = Boolean(
    report &&
      (report.radar.scanning || report.radar.scannedGuilds < report.radar.activeGuilds),
  );

  useEffect(() => {
    const intervalMs = radarIncomplete ? POLL_SCANNING_MS : POLL_IDLE_MS;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [radarIncomplete, load]);

  const runManualScan = async () => {
    setScanningManual(true);
    setNotice(null);
    try {
      const res = await fetch("/api/guilds/activity", { method: "POST" });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body) {
        throw new Error(body?.error ?? "No se pudo revisar la actividad.");
      }
      if (body.status === "skipped") {
        setNotice({
          tone: "ok",
          text: `El radar ya revisó los gremios hace un momento. Próximo escaneo manual disponible a las ${formatClock(body.nextAllowedAt)}.`,
        });
      } else if (body.status === "running") {
        setNotice({
          tone: "ok",
          text: "El radar ya está escaneando plantillas en este momento.",
        });
      } else {
        setNotice({
          tone: "ok",
          text:
            body.guildsUpdated > 0
              ? `Radar actualizado: ${formatNumber(body.guildsUpdated)} ${
                  body.guildsUpdated === 1 ? "plantilla sincronizada" : "plantillas sincronizadas"
                }.`
              : "Directorio comprobado: ningún gremio cambió de número de miembros desde la última lectura.",
        });
      }
      await load();
    } catch (err) {
      setNotice({
        tone: "warn",
        text: err instanceof Error ? err.message : "No se pudo conectar con el radar.",
      });
    } finally {
      setScanningManual(false);
    }
  };

  const guildSelectOptions = useMemo(() => {
    const base =
      directory?.map((g) => ({ id: g.id, name: g.name, count: g.memberCount })) ??
      report?.guildGrowth.map((g) => ({ id: g.id, name: g.name, count: g.memberCount })) ??
      [];
    return [...base].sort((a, b) => {
      if (a.id === DEFAULT_GUILD_ID) return -1;
      if (b.id === DEFAULT_GUILD_ID) return 1;
      return b.count - a.count || a.name.localeCompare(b.name, "es");
    });
  }, [directory, report]);

  const visibleGrowthRows = useMemo(() => {
    if (!report) return [];
    const active = report.guildGrowth.filter((g) => g.entries > 0 || g.exits > 0);
    let list: GuildGrowthRow[];
    if (growthTab === "growing") {
      list = [...active]
        .filter((g) => g.net > 0 || g.entries > 0)
        .sort(
          (a, b) =>
            b.net - a.net ||
            b.entries - a.entries ||
            b.highLevelEntries - a.highLevelEntries,
        );
    } else if (growthTab === "leaving") {
      list = [...active]
        .filter((g) => g.exits > 0)
        .sort(
          (a, b) =>
            b.exits - a.exits ||
            a.net - b.net ||
            b.transfersOut - a.transfersOut,
        );
    } else {
      list = [...active].sort(
        (a, b) =>
          b.entries + b.exits - (a.entries + a.exits) ||
          b.net - a.net ||
          b.memberCount - a.memberCount,
      );
    }
    return showAllGuilds ? list : list.slice(0, 10);
  }, [report, growthTab, showAllGuilds]);

  const totalActiveGuildsWithMoves = useMemo(() => {
    if (!report) return 0;
    return report.guildGrowth.filter((g) => g.entries > 0 || g.exits > 0).length;
  }, [report]);

  const maxAbsNet = useMemo(() => {
    if (!report) return 1;
    return Math.max(
      1,
      ...report.guildGrowth.map((g) => Math.max(Math.abs(g.net), g.entries, g.exits)),
    );
  }, [report]);

  const filteredEvents = useMemo(() => {
    if (!report) return [];
    const needle = normalize(search);
    const gid = guildFilter === "all" ? null : Number(guildFilter);

    return report.events.filter((ev) => {
      if (gid != null && ev.fromGuild?.id !== gid && ev.toGuild?.id !== gid) {
        return false;
      }
      if (eventFilter === "transfer" && ev.type !== "transfer") return false;
      if (eventFilter === "join" && ev.type !== "join") return false;
      if (eventFilter === "leave" && ev.type !== "leave") return false;
      if (
        eventFilter === "heavy" &&
        ev.player.level < 450 &&
        (ev.player.rank == null || ev.player.rank > 250)
      ) {
        return false;
      }

      if (needle) {
        const matchPlayer = normalize(ev.player.name).includes(needle);
        const matchFrom = ev.fromGuild
          ? normalize(ev.fromGuild.name).includes(needle)
          : false;
        const matchTo = ev.toGuild ? normalize(ev.toGuild.name).includes(needle) : false;
        if (!matchPlayer && !matchFrom && !matchTo) return false;
      }

      return true;
    });
  }, [report, search, eventFilter, guildFilter]);

  const pageCount = Math.max(1, Math.ceil(filteredEvents.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageEvents = filteredEvents.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE,
  );

  const jumpToFeedFilter = (nextType: EventFilter, nextGuildId?: number | null) => {
    setEventFilter(nextType);
    if (nextGuildId !== undefined) {
      setGuildFilter(nextGuildId == null ? "all" : String(nextGuildId));
    }
    setPage(1);
    feedTopRef.current?.scrollIntoView({ block: "start" });
  };

  const clearFeedFilters = () => {
    setSearch("");
    setEventFilter("all");
    setGuildFilter("all");
    setPage(1);
  };

  const busy = scanningManual || Boolean(report?.radar.scanning);

  return (
    <div>
      {/* Radar Control & Coverage Header */}
      <section
        aria-labelledby="radar-heading"
        className="rounded-lg border border-line bg-panel p-5 sm:p-6"
      >
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="max-w-2xl">
            <p className="font-display text-xs font-semibold tracking-[0.14em] text-gold uppercase">
              Inteligencia PvP · Endora (PvP)
            </p>
            <h2
              id="radar-heading"
              className="mt-1.5 font-display text-2xl font-bold text-balance sm:text-3xl"
            >
              Monitor de entradas, salidas y cambios de bando
            </h2>
            <p className="mt-2 text-sm text-pretty text-dim sm:text-base">
              Vigila qué jugadores se cambian de gremio, quién queda libre y cuáles gremios
              están reclutando fuerza antes de encontrarte la sorpresa dentro del juego.
            </p>
          </div>

          <div className="flex flex-col items-start gap-3 lg:items-end">
            <div
              role="group"
              aria-label="Ventana de tiempo a analizar"
              className="inline-flex rounded-md border border-line bg-ink p-1"
            >
              {(["24h", "7d", "30d"] as const).map((w) => {
                const active = windowKey === w;
                return (
                  <button
                    key={w}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setWindowKey(w);
                      setPage(1);
                    }}
                    className={`min-h-9 rounded px-3 text-sm font-medium whitespace-nowrap transition-colors ${
                      active
                        ? "bg-gold font-display font-semibold text-ink"
                        : "text-dim hover:text-fg"
                    }`}
                  >
                    {WINDOW_LABELS[w]}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={runManualScan}
              disabled={busy}
              className="inline-flex h-11 items-center gap-2 rounded-md border border-line bg-ink px-4 text-sm font-medium text-fg transition-colors hover:bg-raised disabled:cursor-not-allowed disabled:opacity-60"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className={`size-4 text-gold ${busy ? "motion-safe:animate-spin" : ""}`}
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M20 11a8 8 0 1 0-2.3 5.7" />
                <path d="M20 4v7h-7" />
              </svg>
              {busy ? "Escaneando gremios…" : "Buscar movimientos ahora"}
            </button>
          </div>
        </div>

        {/* Coverage status & baseline progress bar */}
        {report && (
          <div className="mt-5 border-t border-line/70 pt-4">
            {report.radar.scannedGuilds < report.radar.activeGuilds ? (
              <div role="status">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <span className="font-medium text-fg">
                    Escaneando plantillas del servidor:{" "}
                    <span className="text-gold tabular-nums">
                      {formatNumber(report.radar.scannedGuilds)} de{" "}
                      {formatNumber(report.radar.activeGuilds)}
                    </span>{" "}
                    gremios activos
                    {report.radar.currentGuildName && (
                      <span className="text-dim">
                        {" "}
                        · leyendo {report.radar.currentGuildName}
                      </span>
                    )}
                  </span>
                  <span className="text-xs text-dim">
                    Se completa solo en segundo plano sin frenar la EXP/h
                  </span>
                </div>
                <div
                  aria-hidden="true"
                  className="mt-2 h-1.5 overflow-hidden rounded-full bg-raised"
                >
                  <div
                    className="h-full rounded-full bg-gold transition-[width] duration-500"
                    style={{
                      width: `${Math.max(
                        4,
                        Math.round(
                          (report.radar.scannedGuilds /
                            Math.max(1, report.radar.activeGuilds)) *
                            100,
                        ),
                      )}%`,
                    }}
                  />
                </div>
              </div>
            ) : (
              <p className="text-xs text-pretty text-dim sm:text-sm">
                <span className="font-medium text-gain">
                  Radar al 100% ({formatNumber(report.radar.scannedGuilds)}/
                  {formatNumber(report.radar.activeGuilds)} gremios activos)
                </span>
                {report.radar.lastDirectorySyncAt &&
                  ` · revisado ${relativeTime(report.radar.lastDirectorySyncAt, now)}`}
                {" · "}
                Los ingresos cubren los últimos 30 días oficiales del juego; las salidas y
                cambios de bando se registran automáticamente cada 5 min
                {report.radar.liveTrackingSince
                  ? ` desde el ${formatDateTime(report.radar.liveTrackingSince)}`
                  : ""}
                .
              </p>
            )}
          </div>
        )}

        {notice && (
          <p
            role="status"
            className={`mt-4 rounded-md border px-4 py-3 text-sm ${
              notice.tone === "warn" ? "border-loss/50 text-loss" : "border-line text-fg"
            }`}
          >
            {notice.text}
          </p>
        )}
      </section>

      {!report && !loadError && (
        <div role="status" className="mt-6">
          <p className="text-sm text-dim">Cargando actividad de gremios…</p>
          <div aria-hidden="true" className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-28 rounded-lg bg-panel motion-safe:animate-pulse" />
            ))}
          </div>
          <div aria-hidden="true" className="mt-6 h-72 rounded-lg bg-panel motion-safe:animate-pulse" />
        </div>
      )}

      {!report && loadError && (
        <div
          role="alert"
          className="mt-6 rounded-lg border border-line bg-panel px-6 py-10 text-center"
        >
          <h3 className="font-display text-xl font-semibold">
            No se pudo cargar el monitor de actividad
          </h3>
          <p className="mx-auto mt-2 max-w-md text-pretty text-dim">
            Hubo un problema al consultar los movimientos de gremios. Inténtalo de nuevo.
          </p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-5 h-11 rounded-md bg-gold px-5 font-display font-semibold text-ink transition-colors hover:bg-[#f3c466]"
          >
            Reintentar
          </button>
        </div>
      )}

      {report && (
        <>
          {/* 4 Intelligence KPI cards */}
          <section aria-labelledby="radar-kpis-heading" className="mt-6">
            <h3 id="radar-kpis-heading" className="sr-only">
              Resumen de movimientos en {WINDOW_LABELS[windowKey]}
            </h3>
            <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-line bg-panel p-5">
                <dt className="text-sm text-dim">Cambios de bando (A → B)</dt>
                <dd
                  className={`mt-1.5 font-display text-2xl font-bold tabular-nums ${
                    report.kpis.transfers > 0 ? "text-gold" : "text-fg"
                  }`}
                >
                  {formatNumber(report.kpis.transfers)}
                </dd>
                <p className="mt-2 text-sm text-dim">
                  {report.kpis.transfers > 0 ? (
                    <button
                      type="button"
                      onClick={() => jumpToFeedFilter("transfer", null)}
                      className="text-left text-gold underline decoration-gold/40 underline-offset-4 hover:decoration-gold"
                    >
                      Ver quién cambió de gremio
                    </button>
                  ) : (
                    "Se detectan en vivo al saltar de un gremio a otro"
                  )}
                </p>
              </div>

              <div className="rounded-lg border border-line bg-panel p-5">
                <dt className="text-sm text-dim">Nuevos ingresos</dt>
                <dd className="mt-1.5 font-display text-2xl font-bold text-gain tabular-nums">
                  +{formatNumber(report.kpis.joins)}
                </dd>
                <p className="mt-2 text-sm text-dim">
                  {report.kpis.highImpactMoves > 0 ? (
                    <button
                      type="button"
                      onClick={() => jumpToFeedFilter("heavy", null)}
                      className="text-left text-fg underline decoration-dim/50 underline-offset-4 hover:text-gold"
                    >
                      {formatNumber(report.kpis.highImpactMoves)} de Nv. 450+ o Top 250
                    </button>
                  ) : (
                    `En ${WINDOW_LABELS[windowKey].toLowerCase()}`
                  )}
                </p>
              </div>

              <div className="rounded-lg border border-line bg-panel p-5">
                <dt className="text-sm text-dim">Salidas / sin gremio</dt>
                <dd
                  className={`mt-1.5 font-display text-2xl font-bold tabular-nums ${
                    report.kpis.leaves > 0 ? "text-loss" : "text-fg"
                  }`}
                >
                  {report.kpis.leaves > 0
                    ? `−${formatNumber(report.kpis.leaves)}`
                    : "0"}
                </dd>
                <p className="mt-2 text-sm text-dim">
                  {report.kpis.leaves > 0 ? (
                    <button
                      type="button"
                      onClick={() => jumpToFeedFilter("leave", null)}
                      className="text-left text-loss underline decoration-loss/40 underline-offset-4 hover:decoration-loss"
                    >
                      Ver jugadores que salieron
                    </button>
                  ) : (
                    "Ninguna baja detectada aún"
                  )}
                </p>
              </div>

              <div className="rounded-lg border border-line bg-panel p-5">
                <dt className="text-sm text-dim">Gremio que más crece</dt>
                {report.kpis.topGrowingGuild ? (
                  <>
                    <dd className="mt-1.5 flex items-baseline gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          jumpToFeedFilter("all", report.kpis.topGrowingGuild!.id)
                        }
                        className="truncate font-display text-xl font-bold text-fg underline-offset-4 hover:text-gold hover:underline"
                      >
                        {report.kpis.topGrowingGuild.name}
                      </button>
                      <span className="shrink-0 font-display text-lg font-bold text-gain tabular-nums">
                        +{formatNumber(report.kpis.topGrowingGuild.net)}
                      </span>
                    </dd>
                    <p className="mt-2 text-sm text-dim tabular-nums">
                      +{formatNumber(report.kpis.topGrowingGuild.entries)} entradas · −
                      {formatNumber(report.kpis.topGrowingGuild.exits)} salidas
                    </p>
                  </>
                ) : (
                  <>
                    <dd className="mt-1.5 font-display text-xl font-bold text-dim">
                      Sin cambios netos
                    </dd>
                    <p className="mt-2 text-sm text-dim">
                      En {WINDOW_LABELS[windowKey].toLowerCase()}
                    </p>
                  </>
                )}
              </div>
            </dl>
          </section>

          {/* Side-switch corridors when transfers exist */}
          {report.transferRoutes.length > 0 && (
            <section
              aria-labelledby="routes-heading"
              className="mt-8 rounded-lg border border-gold/35 bg-panel p-5"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3
                  id="routes-heading"
                  className="font-display text-lg font-semibold text-gold"
                >
                  Rutas de cambio de bando detectadas
                </h3>
                <p className="text-sm text-dim">
                  Traspasos directos entre gremios en {WINDOW_LABELS[windowKey].toLowerCase()}
                </p>
              </div>

              <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {report.transferRoutes.slice(0, 6).map((route) => (
                  <li
                    key={`${route.fromGuildId}->${route.toGuildId}`}
                    className="rounded-md border border-line bg-ink/70 p-3.5"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="min-w-0 text-sm font-semibold">
                        <button
                          type="button"
                          onClick={() => jumpToFeedFilter("transfer", route.fromGuildId)}
                          className="text-loss hover:underline"
                        >
                          {route.fromGuildName}
                        </button>
                        <span className="mx-1.5 text-gold" aria-hidden="true">
                          →
                        </span>
                        <button
                          type="button"
                          onClick={() => jumpToFeedFilter("transfer", route.toGuildId)}
                          className="text-gain hover:underline"
                        >
                          {route.toGuildName}
                        </button>
                      </p>
                      <span className="shrink-0 rounded bg-gold/20 px-2 py-0.5 font-display text-xs font-semibold text-gold tabular-nums">
                        {route.count} {route.count === 1 ? "jugador" : "jugadores"}
                      </span>
                    </div>
                    <p className="mt-2 truncate text-xs text-dim">
                      {route.players
                        .map((p) => `${p.name} (Nv. ${formatNumber(p.level)})`)
                        .join(", ")}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Guild Growth & Attrition Leaderboard */}
          <section aria-labelledby="growth-heading" className="mt-10">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h3 id="growth-heading" className="font-display text-xl font-semibold">
                  Crecimiento y bajas por gremio
                </h3>
                <p className="mt-1 text-sm text-dim">
                  Qué gremios están reclutando más jugadores y poder en{" "}
                  {WINDOW_LABELS[windowKey].toLowerCase()}
                </p>
              </div>

              <div
                role="group"
                aria-label="Ordenar gremios por tipo de balance"
                className="inline-flex self-start rounded-md border border-line bg-panel p-1"
              >
                {(
                  [
                    ["growing", "Más crecimiento"],
                    ["leaving", "Más salidas"],
                    ["all", "Más movimiento"],
                  ] as const
                ).map(([key, label]) => {
                  const active = growthTab === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setGrowthTab(key)}
                      className={`min-h-9 rounded px-3 text-xs font-medium whitespace-nowrap transition-colors sm:text-sm ${
                        active
                          ? "bg-raised font-semibold text-gold"
                          : "text-dim hover:text-fg"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            {visibleGrowthRows.length === 0 ? (
              <p className="mt-4 rounded-lg border border-dashed border-line px-5 py-8 text-center text-sm text-dim">
                {growthTab === "leaving"
                  ? "Todavía no se han registrado salidas de gremios en esta ventana."
                  : "No hay movimientos registrados para este filtro en la ventana seleccionada."}
              </p>
            ) : (
              <>
                {/* Desktop table */}
                <table className="mt-4 hidden w-full border-collapse md:table">
                  <caption className="sr-only">
                    Balance de entradas y salidas por gremio
                  </caption>
                  <thead>
                    <tr className="text-sm text-dim">
                      <th scope="col" className={`${thBase} pl-2 text-left`}>
                        Gremio
                      </th>
                      <th scope="col" className={`${thBase} text-right`}>
                        Miembros
                      </th>
                      <th scope="col" className={`${thBase} text-right`}>
                        Entradas
                      </th>
                      <th scope="col" className={`${thBase} text-right`}>
                        Salidas
                      </th>
                      <th scope="col" className={`${thBase} text-right`}>
                        Balance neto
                      </th>
                      <th scope="col" className={`${thBase} hidden text-right lg:table-cell`}>
                        Fuerza fichada
                      </th>
                      <th scope="col" className={`${thBase} pr-2 text-right`}>
                        Acción
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleGrowthRows.map((g) => {
                      const barPct = Math.max(
                        4,
                        Math.round((Math.abs(g.net) / maxAbsNet) * 100),
                      );
                      return (
                        <tr
                          key={g.id}
                          className="border-b border-line/60 transition-colors hover:bg-panel"
                        >
                          <td className="py-3 pr-3 pl-2">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => jumpToFeedFilter("all", g.id)}
                                className="font-medium text-fg underline-offset-4 hover:text-gold hover:underline"
                              >
                                {g.name}
                              </button>
                              {g.id === DEFAULT_GUILD_ID && (
                                <span className="rounded bg-gold/20 px-1.5 py-0.5 font-display text-xs font-semibold text-gold">
                                  Destacado
                                </span>
                              )}
                            </div>
                            {g.leaderName && (
                              <span className="block text-xs text-dim">
                                Líder: {g.leaderName}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                            {formatNumber(g.memberCount)}
                          </td>
                          <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                            <span className={g.entries > 0 ? "font-medium text-gain" : "text-dim"}>
                              {g.entries > 0 ? `+${formatNumber(g.entries)}` : "0"}
                            </span>
                            {g.transfersIn > 0 && (
                              <span className="block text-xs text-gold">
                                {formatNumber(g.transfersIn)} de otro gremio
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                            <span className={g.exits > 0 ? "font-medium text-loss" : "text-dim"}>
                              {g.exits > 0 ? `−${formatNumber(g.exits)}` : "0"}
                            </span>
                            {g.transfersOut > 0 && (
                              <span className="block text-xs text-gold">
                                {formatNumber(g.transfersOut)} a otro gremio
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                            <div className="ml-auto w-24">
                              <span className={`font-display font-semibold ${gainTone(g.net)}`}>
                                {formatGain(g.net)}
                              </span>
                              {g.net !== 0 && (
                                <span
                                  aria-hidden="true"
                                  className="mt-1 block h-1 overflow-hidden rounded-full bg-raised"
                                >
                                  <span
                                    className={`block h-full rounded-full ${
                                      g.net > 0 ? "bg-gain" : "bg-loss"
                                    }`}
                                    style={{ width: `${barPct}%` }}
                                  />
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="hidden px-3 py-3 text-right text-sm whitespace-nowrap tabular-nums lg:table-cell">
                            {g.avgEntryLevel != null ? (
                              <>
                                <span className="text-fg">
                                  Nv. medio {formatNumber(g.avgEntryLevel)}
                                  {g.highLevelEntries > 0 && (
                                    <span className="ml-1.5 text-xs text-gold">
                                      ({g.highLevelEntries} Nv.450+)
                                    </span>
                                  )}
                                </span>
                                {g.topRecruitName && g.maxEntryLevel != null && (
                                  <span className="block text-xs text-dim">
                                    Top: {g.topRecruitName} (Nv. {formatNumber(g.maxEntryLevel)})
                                  </span>
                                )}
                              </>
                            ) : (
                              <span className="text-dim">—</span>
                            )}
                          </td>
                          <td className="py-3 pr-2 pl-3 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => onInspectGuild(g.id)}
                              className="inline-flex min-h-9 items-center rounded-md border border-line px-3 text-xs font-medium text-gold transition-colors hover:bg-raised"
                            >
                              Ver plantilla
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                {/* Mobile growth cards */}
                <ul className="mt-4 divide-y divide-line/60 border-y border-line/60 md:hidden">
                  {visibleGrowthRows.map((g) => (
                    <li key={g.id} className="py-3.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => jumpToFeedFilter("all", g.id)}
                            className="truncate text-left font-medium text-fg underline-offset-4 hover:text-gold hover:underline"
                          >
                            {g.name}
                          </button>
                          <p className="text-xs text-dim">
                            {formatNumber(g.memberCount)} miembros
                            {g.avgEntryLevel != null &&
                              ` · fichajes Nv. medio ${formatNumber(g.avgEntryLevel)}`}
                          </p>
                        </div>
                        <span
                          className={`shrink-0 font-display text-lg font-bold tabular-nums ${gainTone(g.net)}`}
                        >
                          {formatGain(g.net)}
                        </span>
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap gap-3 tabular-nums">
                          <span className={g.entries > 0 ? "text-gain" : "text-dim"}>
                            Entradas: {g.entries > 0 ? `+${g.entries}` : "0"}
                          </span>
                          <span className={g.exits > 0 ? "text-loss" : "text-dim"}>
                            Salidas: {g.exits > 0 ? `−${g.exits}` : "0"}
                          </span>
                          {g.topRecruitName && g.maxEntryLevel != null && (
                            <span className="text-dim">
                              Top: {g.topRecruitName} (Nv. {formatNumber(g.maxEntryLevel)})
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => onInspectGuild(g.id)}
                          className="min-h-9 rounded border border-line px-2.5 py-1 font-medium text-gold hover:bg-raised"
                        >
                          Ver plantilla
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>

                {totalActiveGuildsWithMoves > 10 && (
                  <div className="mt-4">
                    <button
                      type="button"
                      onClick={() => setShowAllGuilds((s) => !s)}
                      className="h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised"
                    >
                      {showAllGuilds
                        ? "Mostrar solo el top 10"
                        : `Ver los ${formatNumber(totalActiveGuildsWithMoves)} gremios con movimientos`}
                    </button>
                  </div>
                )}
              </>
            )}
          </section>

          {/* Individual Player Movement Log */}
          <section aria-labelledby="feed-heading" className="mt-10 sm:mt-12">
            <div ref={feedTopRef} className="scroll-mt-4">
              <h3 id="feed-heading" className="font-display text-xl font-semibold">
                Bitácora de jugadores (entradas, salidas y traspasos)
              </h3>
              <p className="mt-1 text-sm text-dim" role="status">
                {filteredEvents.length === report.events.length
                  ? `${formatNumber(report.events.length)} movimientos en ${WINDOW_LABELS[windowKey].toLowerCase()}`
                  : `Mostrando ${formatNumber(filteredEvents.length)} de ${formatNumber(report.events.length)} movimientos`}
              </p>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_14rem_15rem]">
              <div>
                <label htmlFor="movement-search" className="sr-only">
                  Buscar por jugador o gremio
                </label>
                <input
                  id="movement-search"
                  type="search"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Buscar jugador o gremio…"
                  autoComplete="off"
                  spellCheck={false}
                  className={controlClass}
                />
              </div>

              <div className="grid grid-cols-2 gap-3 sm:contents">
                <div>
                  <label htmlFor="movement-type-filter" className="sr-only">
                    Filtrar por tipo de movimiento
                  </label>
                  <select
                    id="movement-type-filter"
                    value={eventFilter}
                    onChange={(e) => {
                      setEventFilter(e.target.value as EventFilter);
                      setPage(1);
                    }}
                    className={controlClass}
                  >
                    <option value="all">Tipo: todos</option>
                    <option value="transfer">Cambios de bando</option>
                    <option value="join">Solo entradas</option>
                    <option value="leave">Solo salidas</option>
                    <option value="heavy">Nv. 450+ / Top 250</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="movement-guild-filter" className="sr-only">
                    Filtrar por gremio involucrado
                  </label>
                  <select
                    id="movement-guild-filter"
                    value={guildFilter}
                    onChange={(e) => {
                      setGuildFilter(e.target.value);
                      setPage(1);
                    }}
                    className={controlClass}
                  >
                    <option value="all">Gremio: todos</option>
                    {guildSelectOptions.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.count})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {filteredEvents.length === 0 ? (
              <div className="mt-4 rounded-lg border border-dashed border-line px-5 py-10 text-center">
                <p className="font-medium">
                  Ningún movimiento coincide con los filtros seleccionados
                </p>
                <p className="mt-1 text-sm text-dim">
                  Prueba ampliando la ventana a 30 días o limpiando los filtros activos.
                </p>
                {(search || eventFilter !== "all" || guildFilter !== "all") && (
                  <button
                    type="button"
                    onClick={clearFeedFilters}
                    className="mt-4 h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised"
                  >
                    Quitar filtros
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Desktop feed table */}
                <table className="mt-4 hidden w-full border-collapse md:table">
                  <caption className="sr-only">
                    Movimientos de entrada, salida y cambio de bando en gremios PvP
                  </caption>
                  <thead>
                    <tr className="text-sm text-dim">
                      <th scope="col" className={`${thBase} pl-2 text-left`}>
                        Movimiento
                      </th>
                      <th scope="col" className={`${thBase} w-full text-left`}>
                        Jugador
                      </th>
                      <th scope="col" className={`${thBase} text-left`}>
                        Trayectoria de gremio
                      </th>
                      <th scope="col" className={`${thBase} text-right`}>
                        Nivel
                      </th>
                      <th scope="col" className={`${thBase} hidden text-right lg:table-cell`}>
                        Exp. hoy
                      </th>
                      <th scope="col" className={`${thBase} pr-2 text-right`}>
                        Cuándo
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageEvents.map((ev) => {
                      const p = ev.player;
                      const heavy =
                        p.level >= 450 || (p.rank != null && p.rank <= 250);
                      return (
                        <tr
                          key={ev.id}
                          onClick={() => {
                            if (p.inRanking) onSelectPlayer(eventPlayerToRow(ev));
                          }}
                          className={`border-b border-line/60 transition-colors ${
                            p.inRanking ? "cursor-pointer hover:bg-panel" : ""
                          }`}
                        >
                          <td className="py-3 pr-3 pl-2 whitespace-nowrap">
                            <EventBadge type={ev.type} />
                          </td>
                          <td className="w-full max-w-0 px-3 py-3">
                            <div className="flex items-center gap-2">
                              {p.inRanking ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSelectPlayer(eventPlayerToRow(ev));
                                  }}
                                  className="truncate rounded-sm text-left font-medium underline-offset-4 hover:underline"
                                >
                                  {p.name}
                                </button>
                              ) : (
                                <a
                                  href={`https://grindhero.online/es/characters/${p.id}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="truncate rounded-sm font-medium underline decoration-dim/50 underline-offset-4 hover:text-gold"
                                >
                                  {p.name} ↗
                                </a>
                              )}
                              {ev.role >= 1 && (
                                <span className="shrink-0 rounded border border-line bg-raised px-1.5 py-0.5 text-xs text-dim">
                                  {guildRoleName(ev.role)}
                                </span>
                              )}
                            </div>
                            <span className="mt-0.5 block text-sm text-dim">
                              <span className="whitespace-nowrap">
                                {p.classId != null ? classLabel(p.classId) : "Fuera del ranking"}
                              </span>
                              {p.rank != null && (
                                <span className="whitespace-nowrap">
                                  {` · #${formatNumber(p.rank)} global`}
                                </span>
                              )}
                              {p.active && (
                                <span className="whitespace-nowrap text-gain">
                                  {" · "}subiendo ahora
                                </span>
                              )}
                            </span>
                          </td>
                          <td className="px-3 py-3 text-sm whitespace-nowrap">
                            <EventTrajectory
                              ev={ev}
                              onFilterGuild={(gid) => {
                                setGuildFilter(String(gid));
                                setPage(1);
                              }}
                            />
                          </td>
                          <td
                            className={`px-3 py-3 text-right whitespace-nowrap tabular-nums ${
                              heavy ? "font-semibold text-gold" : ""
                            }`}
                          >
                            {formatNumber(p.level)}
                          </td>
                          <td
                            className={`hidden px-3 py-3 text-right font-medium whitespace-nowrap tabular-nums lg:table-cell ${
                              p.day != null ? gainTone(p.day) : "text-dim"
                            }`}
                          >
                            {p.day != null ? formatGain(p.day) : "—"}
                          </td>
                          <td className="py-3 pr-2 pl-3 text-right text-sm whitespace-nowrap text-dim">
                            <span className="block text-fg">
                              {relativeTime(ev.occurredAt, now)}
                            </span>
                            <span className="block text-xs">
                              {formatDateTime(ev.occurredAt)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                {/* Mobile feed cards */}
                <ul className="mt-4 divide-y divide-line/60 border-y border-line/60 md:hidden">
                  {pageEvents.map((ev) => {
                    const p = ev.player;
                    const heavy =
                      p.level >= 450 || (p.rank != null && p.rank <= 250);
                    return (
                      <li key={ev.id} className="py-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <EventBadge type={ev.type} />
                          <span className="text-xs text-dim">
                            {relativeTime(ev.occurredAt, now)} ·{" "}
                            {formatDateTime(ev.occurredAt)}
                          </span>
                        </div>

                        <div className="mt-2 flex items-baseline justify-between gap-3">
                          <div className="min-w-0">
                            {p.inRanking ? (
                              <button
                                type="button"
                                onClick={() => onSelectPlayer(eventPlayerToRow(ev))}
                                className="truncate text-left font-medium text-fg underline underline-offset-4 hover:text-gold"
                              >
                                {p.name}
                              </button>
                            ) : (
                              <a
                                href={`https://grindhero.online/es/characters/${p.id}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="truncate font-medium text-fg underline decoration-dim/50 underline-offset-4 hover:text-gold"
                              >
                                {p.name} ↗
                              </a>
                            )}
                            <p className="text-xs text-dim">
                              {p.classId != null ? classLabel(p.classId) : "Fuera del ranking"}
                              {p.rank != null && ` · #${formatNumber(p.rank)} global`}
                              {p.day != null && p.day !== 0 && (
                                <span className={`ml-1.5 font-medium ${gainTone(p.day)}`}>
                                  · hoy {formatCompact(p.day)}
                                </span>
                              )}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 text-sm whitespace-nowrap tabular-nums ${
                              heavy ? "font-semibold text-gold" : "text-fg"
                            }`}
                          >
                            Nv. {formatNumber(p.level)}
                          </span>
                        </div>

                        <div className="mt-2 text-sm">
                          <EventTrajectory
                            ev={ev}
                            onFilterGuild={(gid) => {
                              setGuildFilter(String(gid));
                              setPage(1);
                            }}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>

                {pageCount > 1 && (
                  <nav
                    aria-label="Paginación de movimientos"
                    className="mt-6 flex items-center justify-between gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setPage(currentPage - 1);
                        feedTopRef.current?.scrollIntoView({ block: "start" });
                      }}
                      disabled={currentPage <= 1}
                      className={pagerClass}
                    >
                      Anterior
                    </button>
                    <p className="text-sm text-dim tabular-nums">
                      Página {currentPage} de {pageCount}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setPage(currentPage + 1);
                        feedTopRef.current?.scrollIntoView({ block: "start" });
                      }}
                      disabled={currentPage >= pageCount}
                      className={pagerClass}
                    >
                      Siguiente
                    </button>
                  </nav>
                )}
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function EventBadge({ type }: { type: "transfer" | "join" | "leave" }) {
  if (type === "transfer") {
    return (
      <span className="inline-flex items-center rounded bg-gold/20 px-2 py-0.5 font-display text-xs font-semibold text-gold">
        Cambio de bando
      </span>
    );
  }
  if (type === "leave") {
    return (
      <span className="inline-flex items-center rounded bg-loss/20 px-2 py-0.5 font-display text-xs font-semibold text-loss">
        Salida
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded bg-gain/20 px-2 py-0.5 font-display text-xs font-semibold text-gain">
      Entrada
    </span>
  );
}

function EventTrajectory({
  ev,
  onFilterGuild,
}: {
  ev: GuildMovementEvent;
  onFilterGuild: (guildId: number) => void;
}) {
  if (ev.type === "transfer" && ev.fromGuild && ev.toGuild) {
    return (
      <span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onFilterGuild(ev.fromGuild!.id);
          }}
          className="font-medium text-loss hover:underline"
        >
          {ev.fromGuild.name}
        </button>
        <span className="mx-1.5 font-semibold text-gold" aria-hidden="true">
          →
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onFilterGuild(ev.toGuild!.id);
          }}
          className="font-medium text-gain hover:underline"
        >
          {ev.toGuild.name}
        </button>
      </span>
    );
  }

  if (ev.type === "leave" && ev.fromGuild) {
    return (
      <span>
        <span className="text-dim">Salió de </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onFilterGuild(ev.fromGuild!.id);
          }}
          className="font-medium text-loss hover:underline"
        >
          {ev.fromGuild.name}
        </button>
        {!ev.currentGuild && <span className="text-xs text-dim"> · sin gremio</span>}
      </span>
    );
  }

  if (ev.toGuild) {
    return (
      <span>
        <span className="text-dim">Entró a </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onFilterGuild(ev.toGuild!.id);
          }}
          className="font-medium text-gain hover:underline"
        >
          {ev.toGuild.name}
        </button>
      </span>
    );
  }

  return <span className="text-dim">—</span>;
}
