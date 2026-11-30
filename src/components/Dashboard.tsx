"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DeathsSection } from "@/components/DeathsSection";
import { ExperienceMap } from "@/components/ExperienceMap";
import { GuildSection } from "@/components/GuildSection";
import { OnlineSection } from "@/components/OnlineSection";
import { PlayerDialog } from "@/components/PlayerDialog";
import { TitlesSection } from "@/components/TitlesSection";
import {
  className as classLabel,
  formatClock,
  formatCompact,
  formatDateTime,
  formatGain,
  formatLongDay,
  formatMonthYear,
  formatNumber,
  gainTone,
  normalize,
  relativeTime,
} from "@/lib/format";
import type { CronStatus } from "@/lib/cron-log";
import type { Leaderboard, PlayerRow } from "@/lib/stats";

type Board = Leaderboard & { sync: { running: boolean; page: number; totalPages: number } };
type ActiveView = "general" | "guilds" | "online" | "deaths" | "map" | "titles";
type PeriodKey = "day" | "week" | "month";
type SortKey = "rank" | "perHour" | PeriodKey;
type Sort = { key: SortKey; dir: "asc" | "desc" };
type Notice = { tone: "ok" | "warn"; text: string };

const PAGE_SIZE = 50;
const POLL_MS = 30_000;
const RATE_TOP = 10;
const SYNC_POLL_MS = 3_000;
const NO_PLAYERS: PlayerRow[] = [];
const PERIOD_LABEL: Record<PeriodKey, string> = { day: "Hoy", week: "Semana", month: "Mes" };
const PERIODS: PeriodKey[] = ["day", "week", "month"];

const defaultDir = (key: SortKey): Sort["dir"] => (key === "rank" ? "asc" : "desc");

const controlClass =
  "h-11 w-full rounded-md border border-line bg-panel px-3 text-base text-fg placeholder:text-dim/80 transition-colors hover:border-dim/60";

export function Dashboard() {
  const [timeZone] = useState(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  });
  const [board, setBoard] = useState<Board | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [setupIssue, setSetupIssue] = useState<"db_not_configured" | "db_unreachable" | null>(
    null,
  );
  const [cronStatus, setCronStatus] = useState<CronStatus | null>(null);

  // On Vercel readings depend on the external cron: keep an eye on it.
  useEffect(() => {
    let cancelled = false;
    const loadCron = async () => {
      try {
        const res = await fetch("/api/cron/status", { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as CronStatus;
        if (!cancelled) setCronStatus(body);
      } catch {
        // The indicator is optional; ignore network errors.
      }
    };
    const first = setTimeout(() => void loadCron(), 0);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void loadCron();
    }, 60_000);
    return () => {
      cancelled = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);
  const [slow, setSlow] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const [activeView, setActiveView] = useState<ActiveView>("general");
  const [urlGuildId, setUrlGuildId] = useState<number | null>(null);

  const [query, setQuery] = useState("");
  const [classFilter, setClassFilter] = useState("all");
  const [sort, setSort] = useState<Sort>({ key: "rank", dir: "asc" });
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedFallback, setSelectedFallback] = useState<PlayerRow | null>(null);

  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const listTop = useRef<HTMLDivElement>(null);
  const wasSyncing = useRef(false);
  const askedByUser = useRef(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/ranking?tz=${encodeURIComponent(timeZone)}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { code?: string } | null;
        setSetupIssue(
          body?.code === "db_not_configured" || body?.code === "db_unreachable" ? body.code : null,
        );
        throw new Error(String(res.status));
      }
      const next = (await res.json()) as Board;
      setBoard(next);
      setLoadError(false);
      setSetupIssue(null);
      setNow(Date.now());

      // Tell the user how the scan they asked for ended (a failure is shown
      // by the persistent error banner instead).
      if (wasSyncing.current && !next.sync.running && askedByUser.current) {
        askedByUser.current = false;
        if (!next.tracking.lastError && next.tracking.lastSyncAt) {
          setNotice({
            tone: "ok",
            text: `Ranking actualizado a las ${formatClock(next.tracking.lastSyncAt)}.`,
          });
        }
      }
      wasSyncing.current = next.sync.running;
    } catch {
      setLoadError(true);
    }
  }, [timeZone]);

  useEffect(() => {
    const initUrl = setTimeout(() => {
      const params = new URLSearchParams(window.location.search);
      const gParam = Number(params.get("gremio"));
      if (Number.isInteger(gParam) && gParam > 0) {
        setUrlGuildId(gParam);
        setActiveView("guilds");
      } else if (params.get("vista") === "gremios" || params.get("modo") === "radar") {
        setActiveView("guilds");
      } else if (params.get("vista") === "en-linea") {
        setActiveView("online");
      } else if (params.get("vista") === "muertes") {
        setActiveView("deaths");
      } else if (params.get("vista") === "mapa") {
        setActiveView("map");
      } else if (params.get("vista") === "titulos") {
        setActiveView("titles");
      }
    }, 0);
    return () => clearTimeout(initUrl);
  }, []);

  const switchView = useCallback((next: ActiveView, guildOverride?: number | null) => {
    setActiveView(next);
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (next === "guilds") {
      url.searchParams.set("vista", "gremios");
      const gid = guildOverride ?? urlGuildId;
      if (gid) url.searchParams.set("gremio", String(gid));
    } else {
      url.searchParams.delete("gremio");
      url.searchParams.delete("modo");
      if (next === "online") url.searchParams.set("vista", "en-linea");
      else if (next === "deaths") url.searchParams.set("vista", "muertes");
      else if (next === "map") url.searchParams.set("vista", "mapa");
      else if (next === "titles") url.searchParams.set("vista", "titulos");
      else url.searchParams.delete("vista");
    }
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }, [urlGuildId]);

  const handleGuildChange = useCallback((gid: number) => {
    setUrlGuildId(gid);
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.set("vista", "gremios");
    url.searchParams.set("gremio", String(gid));
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }, []);

  const openPlayerFromGuild = useCallback((player: PlayerRow) => {
    setSelectedFallback(player);
    setSelectedId(player.id);
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const whenVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    const poll = setInterval(whenVisible, POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    const slowTimer = setTimeout(() => setSlow(true), 2_500);
    document.addEventListener("visibilitychange", whenVisible);
    return () => {
      clearTimeout(first);
      clearInterval(poll);
      clearInterval(tick);
      clearTimeout(slowTimer);
      document.removeEventListener("visibilitychange", whenVisible);
    };
  }, [load]);

  // While a scan is running, follow its progress closely.
  const syncRunning = Boolean(board?.sync.running);
  useEffect(() => {
    if (!syncRunning) return;
    const fast = setInterval(() => void load(), SYNC_POLL_MS);
    return () => clearInterval(fast);
  }, [syncRunning, load]);

  const refresh = async () => {
    setRefreshing(true);
    setNotice(null);
    try {
      const res = await fetch("/api/sync", { method: "POST" });
      const body = await res.json();
      if (!res.ok) throw new Error(String(res.status));
      if (body.status === "skipped") {
        setNotice({
          tone: "ok",
          text: `Los datos ya están al día. Se podrá volver a consultar el juego a las ${formatClock(body.nextAllowedAt)}.`,
        });
      } else {
        askedByUser.current = true;
      }
    } catch {
      setNotice({ tone: "warn", text: "No se pudo iniciar la actualización. Inténtalo de nuevo." });
    }
    await load();
    setRefreshing(false);
  };

  const players = board?.players ?? NO_PLAYERS;

  const classOptions = useMemo(
    () =>
      [...new Set(players.map((p) => p.classId))].sort((a, b) =>
        classLabel(a).localeCompare(classLabel(b), "es"),
      ),
    [players],
  );

  const leaders = useMemo(() => {
    const build = (key: PeriodKey) => {
      const active = players.filter((p) => p[key] > 0).sort((a, b) => b[key] - a[key]);
      return { top: active.slice(0, 3), activeCount: active.length };
    };
    return { day: build("day"), week: build("week"), month: build("month") };
  }, [players]);

  const rateBoard = useMemo(() => {
    const gaining = players.filter((p) => p.perHour > 0).sort((a, b) => b.perHour - a.perHour);
    return {
      top: gaining.slice(0, RATE_TOP),
      best: gaining[0]?.perHour ?? 0,
      activeNow: players.filter((p) => p.active).length,
    };
  }, [players]);

  const sorted = useMemo(() => {
    const needle = normalize(query);
    const list = players.filter(
      (p) =>
        (classFilter === "all" || p.classId === Number(classFilter)) &&
        (!needle || normalize(p.name).includes(needle)),
    );
    const direction = sort.dir === "asc" ? 1 : -1;
    return list.sort((a, b) => (a[sort.key] - b[sort.key]) * direction || a.rank - b.rank);
  }, [players, query, classFilter, sort]);

  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visible = sorted.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const selected =
    selectedId == null
      ? null
      : (players.find((p) => p.id === selectedId) ?? selectedFallback);

  const trackingSince = board?.tracking.since ?? null;
  const trackingSinceMs = trackingSince ? Date.parse(trackingSince) : 0;

  /** True when this player's history starts later than everyone else's within the period. */
  const isPartial = (p: PlayerRow, key: PeriodKey) => {
    if (!board || !p.trackedSince) return false;
    const started = Date.parse(p.trackedSince);
    return started > Date.parse(board.periods[key].start) && started > trackingSinceMs + 60_000;
  };
  const anyPartial = visible.some((p) => PERIODS.some((k) => isPartial(p, k)));

  const changeSort = (key: SortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { key, dir: defaultDir(key) },
    );
    setPage(1);
  };

  const goToPage = (next: number) => {
    setPage(next);
    listTop.current?.scrollIntoView({ block: "start" });
  };

  const showAllRates = () => {
    setQuery("");
    setClassFilter("all");
    setSort({ key: "perHour", dir: "desc" });
    setPage(1);
    listTop.current?.scrollIntoView({ block: "start" });
  };

  const clearFilters = () => {
    setQuery("");
    setClassFilter("all");
    setPage(1);
  };

  // Say plainly what the EXP/h figures are based on: normally the last hour,
  // less while tracking is young, more right after an outage.
  const rate = board?.rate;
  const rateWindow =
    rate?.from && rate.to && rate.minutes != null
      ? `Medido entre las ${formatClock(rate.from)} y las ${formatClock(rate.to)} (${rate.minutes} min, llevado a una hora)`
      : null;

  const busy = refreshing || syncRunning;
  const progress =
    board && board.sync.totalPages > 0
      ? `página ${board.sync.page} de ${board.sync.totalPages}`
      : "conectando";

  return (
    <div className="mx-auto max-w-6xl px-4 pb-16 sm:px-6">
      <header className="pt-8 sm:pt-12">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="font-display text-sm font-semibold tracking-[0.14em] text-gold uppercase">
              Grind Hero · Endora (PvP)
            </p>
            <h1 className="mt-2 font-display text-4xl leading-none font-bold text-balance sm:text-5xl">
              Ranking de experiencia
            </h1>
            <p className="mt-3 max-w-xl text-pretty text-dim">
              Quién hace más EXP por hora en el servidor PvP, quién está en línea y cuántas horas
              lleva jugando hoy, y el ranking interno de cada gremio.
            </p>
          </div>

          <div className="flex flex-col items-start gap-3 lg:items-end">
            <p className="text-sm text-dim lg:text-right">
              {!board
                ? setupIssue
                  ? "Configuración pendiente"
                  : "Conectando…"
                : syncRunning
                  ? `Leyendo el ranking del juego: ${progress}`
                  : board.tracking.lastSyncAt
                    ? `Actualizado ${relativeTime(board.tracking.lastSyncAt, now)} · lectura cada 5 min`
                    : "Sin datos todavía"}
            </p>
            {cronStatus?.mode === "cron" && <CronIndicator status={cronStatus} now={now} />}
            <button
              type="button"
              onClick={refresh}
              disabled={busy || !board}
              className="inline-flex h-11 shrink-0 items-center gap-2 rounded-md bg-gold px-4 font-display font-semibold text-ink transition-colors hover:bg-[#f3c466] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className={`size-4 ${busy ? "motion-safe:animate-spin" : ""}`}
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M20 11a8 8 0 1 0-2.3 5.7" />
                <path d="M20 4v7h-7" />
              </svg>
              {busy ? "Actualizando…" : "Actualizar ahora"}
            </button>
          </div>
        </div>

        <div aria-live="polite" className="mt-4 space-y-2 empty:mt-0">
          {notice && (
            <p
              className={`rounded-md border px-4 py-3 text-sm ${
                notice.tone === "warn" ? "border-loss/50 text-loss" : "border-line text-fg"
              }`}
            >
              {notice.text}
            </p>
          )}
          {board && !notice && (board.tracking.lastError || loadError) && players.length > 0 && (
            <p className="rounded-md border border-loss/50 px-4 py-3 text-sm text-loss">
              {loadError
                ? "No se pudo refrescar la página; se muestran los últimos datos cargados."
                : `El último intento de consultar Grind Hero falló (${board.tracking.lastError}).`}
              {board.tracking.lastSyncAt &&
                ` Datos de las ${formatClock(board.tracking.lastSyncAt)}.`}
            </p>
          )}
        </div>

        <div
          role="tablist"
          aria-label="Vistas del monitor"
          className="mt-7 flex flex-wrap gap-x-3 gap-y-1 border-b border-line sm:gap-x-6"
        >
          {(
            [
              ["general", "tab-general", "panel-general", "General", "Ranking general"],
              ["guilds", "tab-guilds", "panel-guilds", "Gremios", "Ranking por gremio"],
              ["online", "tab-online", "panel-online", "En línea", "Jugadores en línea"],
              ["deaths", "tab-deaths", "panel-deaths", "Muertes", "Tracker de muertes"],
              ["map", "tab-map", "panel-map", "Mapa", "Mapa del top 200"],
              ["titles", "tab-titles", "panel-titles", "Títulos", "Títulos y bonos"],
            ] as const
          ).map(([key, id, panel, shortLabel, longLabel]) => {
            const active = activeView === key;
            return (
              <button
                key={key}
                type="button"
                id={id}
                role="tab"
                aria-selected={active}
                aria-controls={panel}
                onClick={() => switchView(key)}
                className={`-mb-px inline-flex min-h-11 items-center gap-1.5 border-b-2 px-0.5 pb-2.5 font-display text-xs font-semibold whitespace-nowrap transition-colors sm:gap-2 sm:px-1 sm:text-base ${
                  active ? "border-gold text-gold" : "border-transparent text-dim hover:text-fg"
                }`}
              >
                {key === "online" && (
                  <span aria-hidden="true" className="relative inline-flex size-2">
                    <span className="absolute inline-flex size-full rounded-full bg-gain opacity-60 motion-safe:animate-ping" />
                    <span className="relative inline-flex size-2 rounded-full bg-gain" />
                  </span>
                )}
                <span className="sm:hidden">{shortLabel}</span>
                <span className="hidden sm:inline">{longLabel}</span>
                {key === "guilds" && (
                  <span className="hidden rounded bg-gold/15 px-1.5 py-0.5 font-sans text-xs font-medium text-gold sm:inline">
                    PvP
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </header>

      <main className="mt-8 sm:mt-10">
        {activeView === "guilds" ? (
          <div id="panel-guilds" role="tabpanel" aria-labelledby="tab-guilds">
            <GuildSection
              timeZone={timeZone}
              now={now}
              initialGuildId={urlGuildId}
              onGuildChange={handleGuildChange}
              onSelectPlayer={openPlayerFromGuild}
            />
          </div>
        ) : activeView === "online" ? (
          <div id="panel-online" role="tabpanel" aria-labelledby="tab-online">
            <OnlineSection
              timeZone={timeZone}
              now={now}
              boardPlayers={players}
              onSelectPlayer={openPlayerFromGuild}
            />
          </div>
        ) : activeView === "deaths" ? (
          <div id="panel-deaths" role="tabpanel" aria-labelledby="tab-deaths">
            <DeathsSection
              timeZone={timeZone}
              now={now}
              boardPlayers={players}
              onSelectPlayer={openPlayerFromGuild}
              onInspectGuild={(gid) => {
                setUrlGuildId(gid);
                switchView("guilds", gid);
              }}
            />
          </div>
        ) : activeView === "map" ? (
          <div id="panel-map" role="tabpanel" aria-labelledby="tab-map">
            <ExperienceMap
              players={players}
              loading={!board}
              onSelectPlayer={openPlayerFromGuild}
            />
          </div>
        ) : activeView === "titles" ? (
          <div id="panel-titles" role="tabpanel" aria-labelledby="tab-titles">
            <TitlesSection />
          </div>
        ) : (
          <div id="panel-general" role="tabpanel" aria-labelledby="tab-general">
        {!board && !loadError && <LoadingState slow={slow} />}

        {!board && loadError && setupIssue && (
          <SetupPanel
            issue={setupIssue}
            onRetry={() => {
              setLoadError(false);
              void load();
            }}
          />
        )}

        {!board && loadError && !setupIssue && (
          <Panel
            title="No se pudo cargar el ranking"
            body="Hubo un problema al conectar con el servidor. Comprueba tu conexión y vuelve a intentarlo."
            action="Reintentar"
            onAction={() => {
              setLoadError(false);
              void load();
            }}
          />
        )}

        {board && players.length === 0 && !syncRunning && board.tracking.lastError && (
          <Panel
            title="No se pudo descargar el ranking"
            body={`La consulta a grindhero.online falló (${board.tracking.lastError}). Puede ser un problema temporal del sitio del juego.`}
            action={refreshing ? "Consultando…" : "Volver a intentar"}
            onAction={refresh}
          />
        )}

        {board && players.length === 0 && (syncRunning || !board.tracking.lastError) && (
          <div role="status" className="rounded-lg border border-line bg-panel px-6 py-10 text-center">
            <h2 className="font-display text-xl font-semibold">
              Descargando el ranking por primera vez
            </h2>
            <p className="mx-auto mt-2 max-w-md text-pretty text-dim">
              Tarda alrededor de un minuto porque el juego limita la velocidad de las consultas.
              Esta página se actualizará sola.
            </p>
            <div
              aria-hidden="true"
              className="mx-auto mt-6 h-1.5 max-w-sm overflow-hidden rounded-full bg-raised"
            >
              <div
                className="h-full rounded-full bg-gold transition-[width] duration-500 motion-reduce:transition-none"
                style={{
                  width: `${board.sync.totalPages ? Math.round((board.sync.page / board.sync.totalPages) * 100) : 3}%`,
                }}
              />
            </div>
            <p className="mt-3 text-sm text-dim tabular-nums">
              {board.sync.totalPages > 0
                ? `Página ${board.sync.page} de ${board.sync.totalPages}`
                : "Conectando con Grind Hero…"}
            </p>
          </div>
        )}

        {board && players.length > 0 && (
          <>
            <section aria-labelledby="rate-title">
              <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                <h2 id="rate-title" className="font-display text-xl font-semibold">
                  Ranking de EXP/h
                </h2>
                <p className="text-sm text-dim">
                  {rateWindow ? `${rateWindow} · se recalcula cada 5 min` : "Se recalcula cada 5 min"}
                </p>
              </div>

              <div className="mt-4 rounded-lg border border-line bg-panel p-5">
                {rateBoard.top.length === 0 ? (
                  <p className="text-pretty text-dim">
                    {rateWindow
                      ? "Ningún jugador del ranking ha ganado experiencia en este intervalo."
                      : "Hacen falta dos lecturas del juego (5 min entre ellas) para medir la EXP/h. La segunda llegará en unos minutos y esta lista se llenará sola."}
                  </p>
                ) : (
                  <ol className="grid grid-cols-1 gap-x-10 lg:grid-flow-col lg:grid-cols-2 lg:grid-rows-5">
                    {rateBoard.top.map((p, i) => (
                      <li key={p.id} className="min-w-0">
                        <button
                          type="button"
                          onClick={() => setSelectedId(p.id)}
                          className="-mx-2 block w-[calc(100%+1rem)] rounded-md px-2 py-2.5 text-left transition-colors hover:bg-raised"
                        >
                          <span className="flex items-baseline gap-3">
                            <span className="w-6 shrink-0 font-display font-semibold text-gold tabular-nums">
                              {i + 1}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-medium">{p.name}</span>
                              <span className="block text-sm text-dim">
                                <span className="whitespace-nowrap">
                                  {classLabel(p.classId)} · Nivel {formatNumber(p.level)}
                                </span>
                                {p.active && (
                                  <span className="block whitespace-nowrap text-gain sm:inline">
                                    <span className="hidden text-dim sm:inline"> · </span>
                                    subiendo ahora
                                  </span>
                                )}
                              </span>
                            </span>
                            <span className="shrink-0 font-display text-lg font-semibold text-gain tabular-nums">
                              <span className="sm:hidden">{formatCompact(p.perHour)}</span>
                              <span className="hidden sm:inline">{formatNumber(p.perHour)}</span>
                              <span className="font-sans text-sm font-normal text-dim">/h</span>
                            </span>
                          </span>
                          <span aria-hidden="true" className="mt-2 block h-1 rounded-full bg-raised">
                            <span
                              className="block h-full rounded-full bg-gain"
                              style={{ width: `${Math.max((p.perHour / rateBoard.best) * 100, 1.5)}%` }}
                            />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}

                {rateWindow && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-line pt-4">
                  <p className="text-sm text-dim">
                    {rateBoard.activeNow === 1
                      ? "1 jugador ganó experiencia entre las dos últimas lecturas"
                      : `${formatNumber(rateBoard.activeNow)} jugadores ganaron experiencia entre las dos últimas lecturas`}
                  </p>
                  <button
                    type="button"
                    onClick={showAllRates}
                    className="h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised"
                  >
                    Ver la EXP/h de todos
                  </button>
                </div>
                )}
              </div>
            </section>

            <section aria-labelledby="leaders-title" className="mt-10 sm:mt-12">
              <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                <h2 id="leaders-title" className="font-display text-xl font-semibold">
                  Quién sube más
                </h2>
                {trackingSince && (
                  <p className="text-sm text-dim">
                    Seguimiento activo desde el {formatDateTime(trackingSince)}
                  </p>
                )}
              </div>

              <div className="mt-4 grid gap-4 lg:grid-cols-3">
                {PERIODS.map((key) => {
                  const start = board.periods[key].start;
                  const incomplete = trackingSinceMs > Date.parse(start);
                  const range =
                    key === "day"
                      ? formatLongDay(start)
                      : key === "week"
                        ? `desde el ${formatLongDay(start)}`
                        : formatMonthYear(start);
                  const { top, activeCount } = leaders[key];
                  return (
                    <article key={key} className="flex flex-col rounded-lg border border-line bg-panel p-5">
                      <header className="flex items-baseline justify-between gap-3">
                        <h3 className="font-display text-lg font-semibold">
                          {key === "day" ? "Hoy" : key === "week" ? "Esta semana" : "Este mes"}
                        </h3>
                        <p className="text-right text-sm text-dim">{range}</p>
                      </header>

                      {top.length === 0 ? (
                        <p className="mt-4 flex-1 text-sm text-pretty text-dim">
                          Todavía no se ha registrado experiencia ganada en este período. Aparecerá
                          aquí en cuanto los jugadores suban.
                        </p>
                      ) : (
                        <ol className="mt-3 flex-1">
                          {top.map((p, i) => (
                            <li key={p.id} className="border-b border-line/60 last:border-0">
                              <button
                                type="button"
                                onClick={() => setSelectedId(p.id)}
                                className="-mx-2 flex min-h-11 w-[calc(100%+1rem)] items-baseline gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-raised"
                              >
                                <span className="w-4 shrink-0 font-display font-semibold text-gold">
                                  {i + 1}
                                </span>
                                <span className={`min-w-0 flex-1 truncate ${i === 0 ? "text-lg font-semibold" : ""}`}>
                                  {p.name}
                                </span>
                                <span
                                  className={`shrink-0 font-display font-semibold text-gain tabular-nums ${i === 0 ? "text-lg" : ""}`}
                                >
                                  {formatGain(p[key])}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ol>
                      )}

                      <p className="mt-3 text-sm text-dim">
                        {activeCount === 1
                          ? "1 jugador sumó experiencia"
                          : `${formatNumber(activeCount)} jugadores sumaron experiencia`}
                        {incomplete && trackingSince && (
                          <span className="block">
                            Cuenta desde el {formatDateTime(trackingSince)}, cuando empezó el
                            seguimiento
                          </span>
                        )}
                      </p>
                    </article>
                  );
                })}
              </div>
            </section>

            <section aria-labelledby="table-title" className="mt-10 sm:mt-12">
              <div ref={listTop} className="scroll-mt-4">
                <h2 id="table-title" className="font-display text-xl font-semibold">
                  Todos los jugadores
                </h2>
                <p className="mt-1 text-sm text-dim" role="status">
                  {sorted.length === players.length
                    ? `${formatNumber(players.length)} jugadores en el ranking`
                    : `${formatNumber(sorted.length)} de ${formatNumber(players.length)} jugadores`}
                </p>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_13rem_15rem]">
                <div>
                  <label htmlFor="player-search" className="sr-only">
                    Buscar jugador por nombre
                  </label>
                  <input
                    id="player-search"
                    type="search"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setPage(1);
                    }}
                    placeholder="Buscar jugador…"
                    autoComplete="off"
                    spellCheck={false}
                    className={controlClass}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3 sm:contents">
                  <div>
                    <label htmlFor="class-filter" className="sr-only">
                      Filtrar por clase
                    </label>
                    <select
                      id="class-filter"
                      value={classFilter}
                      onChange={(e) => {
                        setClassFilter(e.target.value);
                        setPage(1);
                      }}
                      className={controlClass}
                    >
                      <option value="all">Todas las clases</option>
                      {classOptions.map((id) => (
                        <option key={id} value={id}>
                          {classLabel(id)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="sort-by" className="sr-only">
                      Ordenar por
                    </label>
                    <select
                      id="sort-by"
                      value={sort.key}
                      onChange={(e) => {
                        const key = e.target.value as SortKey;
                        setSort({ key, dir: defaultDir(key) });
                        setPage(1);
                      }}
                      className={controlClass}
                    >
                      <option value="rank">Orden: posición</option>
                      <option value="perHour">Orden: EXP/h</option>
                      <option value="day">Orden: hoy</option>
                      <option value="week">Orden: semana</option>
                      <option value="month">Orden: mes</option>
                    </select>
                  </div>
                </div>
              </div>

              {sorted.length === 0 ? (
                <div className="mt-4 rounded-lg border border-dashed border-line px-5 py-10 text-center">
                  <p className="font-medium">Ningún jugador coincide con la búsqueda</p>
                  <p className="mt-1 text-sm text-dim">
                    Solo se siguen los {formatNumber(players.length)} jugadores que aparecen en el
                    ranking del juego.
                  </p>
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="mt-4 h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised"
                  >
                    Quitar filtros
                  </button>
                </div>
              ) : (
                <>
                  {/* Wide screens: sortable table */}
                  <table className="mt-4 hidden w-full border-collapse md:table">
                    <caption className="sr-only">
                      Ranking de experiencia de Endora (PvP) con la EXP por hora y la experiencia
                      ganada hoy, esta semana y este mes
                    </caption>
                    <thead>
                      <tr className="text-sm text-dim">
                        <SortableTh label="#" sortKey="rank" sort={sort} onSort={changeSort} align="left" />
                        <th scope="col" className={`${thBase} w-full text-left`}>
                          Jugador
                        </th>
                        <th scope="col" className={`${thBase} hidden text-right lg:table-cell`}>
                          Nivel
                        </th>
                        <th scope="col" className={`${thBase} hidden text-right lg:table-cell`}>
                          Experiencia total
                        </th>
                        <SortableTh label="EXP/h" sortKey="perHour" sort={sort} onSort={changeSort} align="right" />
                        {PERIODS.map((key) => (
                          <SortableTh
                            key={key}
                            label={PERIOD_LABEL[key]}
                            sortKey={key}
                            sort={sort}
                            onSort={changeSort}
                            align="right"
                          />
                        ))}
                        <th scope="col" className={`${thBase} hidden text-right xl:table-cell`}>
                          Última conexión
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((p) => (
                        <tr
                          key={p.id}
                          onClick={() => setSelectedId(p.id)}
                          className="cursor-pointer border-b border-line/60 transition-colors hover:bg-panel"
                        >
                          <td
                            className={`py-3 pr-3 pl-2 font-display font-semibold tabular-nums ${p.rank <= 3 ? "text-gold" : "text-dim"}`}
                          >
                            {p.rank}
                          </td>
                          <td className="w-full max-w-0 px-3 py-3">
                            <button
                              type="button"
                              onClick={() => setSelectedId(p.id)}
                              className="block max-w-full truncate rounded-sm text-left font-medium underline-offset-4 hover:underline"
                            >
                              {p.name}
                            </button>
                            <span className="block truncate text-sm text-dim">
                              {classLabel(p.classId)}
                              <span className="lg:hidden"> · Nivel {formatNumber(p.level)}</span>
                              {p.schedule && (
                                <span className="text-gold/85">
                                  {` · ${p.schedule.range} (${p.schedule.period})`}
                                </span>
                              )}
                            </span>
                          </td>
                          <td className="hidden px-3 py-3 text-right tabular-nums lg:table-cell">{formatNumber(p.level)}</td>
                          <td className="hidden px-3 py-3 text-right whitespace-nowrap text-dim tabular-nums lg:table-cell">
                            {formatNumber(p.exp)}
                          </td>
                          <td
                            className={`px-3 py-3 text-right font-medium whitespace-nowrap tabular-nums ${gainTone(p.perHour)} ${sort.key === "perHour" ? "bg-raised/50" : ""}`}
                          >
                            {formatGain(p.perHour)}
                          </td>
                          {PERIODS.map((key) => (
                            <td
                              key={key}
                              className={`px-3 py-3 text-right font-medium whitespace-nowrap tabular-nums ${gainTone(p[key])} ${sort.key === key ? "bg-raised/50" : ""}`}
                            >
                              {formatGain(p[key])}
                              {isPartial(p, key) && <PartialMark />}
                            </td>
                          ))}
                          <td className="hidden py-3 pr-2 pl-3 text-right text-sm whitespace-nowrap text-dim xl:table-cell">
                            {relativeTime(p.lastSeenAt, now)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {/* Small screens: one tappable card per player */}
                  <ul className="mt-4 divide-y divide-line/60 border-y border-line/60 md:hidden">
                    {visible.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedId(p.id)}
                          className="-mx-2 block w-[calc(100%+1rem)] rounded-md px-2 py-3.5 text-left transition-colors active:bg-panel"
                        >
                          <span className="flex items-baseline gap-3">
                            <span
                              className={`w-10 shrink-0 font-display font-semibold tabular-nums ${p.rank <= 3 ? "text-gold" : "text-dim"}`}
                            >
                              {p.rank}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-medium">{p.name}</span>
                              <span className="block text-sm text-dim">
                                {classLabel(p.classId)} · Nivel {formatNumber(p.level)}
                              </span>
                              {p.schedule && (
                                <span className="block text-xs text-gold/90">
                                  Horario: {p.schedule.range} ({p.schedule.period})
                                </span>
                              )}
                            </span>
                            <span className="shrink-0 text-right">
                              <span className="block text-xs text-dim">EXP/h</span>
                              <span className={`block font-medium tabular-nums ${gainTone(p.perHour)}`}>
                                {formatGain(p.perHour, true)}
                              </span>
                            </span>
                          </span>
                          <span className="mt-2.5 grid grid-cols-3 gap-2 pl-[3.25rem]">
                            {PERIODS.map((key) => (
                              <span key={key} className="min-w-0">
                                <span className="block text-xs text-dim">{PERIOD_LABEL[key]}</span>
                                <span className={`block font-medium tabular-nums ${gainTone(p[key])}`}>
                                  {formatGain(p[key], true)}
                                  {isPartial(p, key) && <PartialMark />}
                                </span>
                              </span>
                            ))}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>

                  {anyPartial && (
                    <p className="mt-3 text-sm text-dim">
                      * Entró al ranking después de empezar el período: su ganancia cuenta desde su
                      primera captura.
                    </p>
                  )}

                  {pageCount > 1 && (
                    <nav
                      aria-label="Paginación del ranking"
                      className="mt-6 flex items-center justify-between gap-3"
                    >
                      <button
                        type="button"
                        onClick={() => goToPage(currentPage - 1)}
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
                        onClick={() => goToPage(currentPage + 1)}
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
        )}
      </main>

      <footer className="mt-14 border-t border-line pt-6 text-sm text-pretty text-dim">
        <p>
          Sitio no oficial. Los datos provienen del{" "}
          <a
            href="https://grindhero.online/es/ranking"
            target="_blank"
            rel="noopener noreferrer"
            className="text-fg underline decoration-dim/60 underline-offset-4 hover:decoration-fg"
          >
            ranking público
            <span className="sr-only"> (se abre en una pestaña nueva)</span>
          </a>{" "}
          y del{" "}
          <a
            href="https://grindhero.online/es/guilds"
            target="_blank"
            rel="noopener noreferrer"
            className="text-fg underline decoration-dim/60 underline-offset-4 hover:decoration-fg"
          >
            directorio de gremios de Grind Hero
            <span className="sr-only"> (se abre en una pestaña nueva)</span>
          </a>
          . El juego solo publica la experiencia total, así que las ganancias se calculan comparando
          lecturas guardadas cada 5 minutos. La EXP/h es lo ganado entre las dos últimas lecturas (5 min), llevado a una hora. Los días, semanas (de lunes a domingo) y meses siguen tu hora local.
        </p>
      </footer>

      <PlayerDialog
        player={selected}
        timeZone={timeZone}
        onClose={() => {
          setSelectedId(null);
          setSelectedFallback(null);
        }}
      />
    </div>
  );
}

const thBase = "sticky top-0 z-10 border-b border-line bg-ink px-3 py-3 font-medium whitespace-nowrap";

const pagerClass =
  "h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent";

function SortableTh({
  label,
  sortKey,
  sort,
  onSort,
  align,
}: {
  label: string;
  sortKey: SortKey;
  sort: Sort;
  onSort: (key: SortKey) => void;
  align: "left" | "right";
}) {
  const active = sort.key === sortKey;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      className={`${thBase} ${align === "right" ? "text-right" : "text-left"} ${sortKey === "rank" ? "pl-2" : ""}`}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`-my-2 inline-flex min-h-9 items-center gap-1 rounded-sm font-medium transition-colors hover:text-fg ${align === "right" ? "flex-row-reverse" : ""} ${active ? "text-gold" : ""}`}
      >
        {label}
        <span aria-hidden="true" className={`text-xs ${active ? "" : "opacity-0"}`}>
          {sort.dir === "asc" ? "▲" : "▼"}
        </span>
      </button>
    </th>
  );
}

function PartialMark() {
  return (
    <>
      <span aria-hidden="true" className="text-dim">
        *
      </span>
      <span className="sr-only"> (ganancia parcial)</span>
    </>
  );
}

function Panel({
  title,
  body,
  action,
  onAction,
}: {
  title: string;
  body: string;
  action: string;
  onAction: () => void;
}) {
  return (
    <div role="alert" className="rounded-lg border border-line bg-panel px-6 py-10 text-center">
      <h2 className="font-display text-xl font-semibold">{title}</h2>
      <p className="mx-auto mt-2 max-w-md text-pretty text-dim">{body}</p>
      <button
        type="button"
        onClick={onAction}
        className="mt-5 h-11 rounded-md bg-gold px-5 font-display font-semibold text-ink transition-colors hover:bg-[#f3c466]"
      >
        {action}
      </button>
    </div>
  );
}

function CronIndicator({ status, now }: { status: CronStatus; now: number }) {
  const RECENT_MS = 12 * 60_000;
  const lastOkMs = status.lastOkAt ? Date.parse(status.lastOkAt) : 0;
  const last = status.lastCall;
  const lastMs = last ? Date.parse(last.at) : 0;

  let ok = false;
  let text: string;
  if (last && last.result !== "ok" && now - lastMs < RECENT_MS && lastMs >= lastOkMs) {
    text =
      last.result === "bad_key"
        ? "El cron llama con una clave que no coincide con CRON_SECRET"
        : "El cron llama sin la clave (?key=)";
  } else if (lastOkMs && now - lastOkMs < RECENT_MS) {
    ok = true;
    text = `Lecturas automáticas activas · cron ${relativeTime(status.lastOkAt, now)}`;
  } else if (lastOkMs) {
    text = `El cron no llama desde ${relativeTime(status.lastOkAt, now)}`;
  } else {
    text = "El cron aún no ha llamado: solo se lee con la página abierta";
  }

  return (
    <p
      role="status"
      className={`flex items-center gap-1.5 text-xs lg:justify-end ${ok ? "text-gain" : "text-loss"}`}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 rounded-full ${ok ? "bg-gain" : "bg-loss"}`}
      />
      {text}
    </p>
  );
}

function SetupPanel({
  issue,
  onRetry,
}: {
  issue: "db_not_configured" | "db_unreachable";
  onRetry: () => void;
}) {
  const missing = issue === "db_not_configured";
  return (
    <div role="alert" className="rounded-lg border border-gold/40 bg-panel px-6 py-8 sm:px-8">
      <p className="font-display text-xs font-semibold tracking-[0.14em] text-gold uppercase">
        Configuración pendiente
      </p>
      <h2 className="mt-2 font-display text-2xl font-semibold text-balance">
        {missing ? "Falta conectar la base de datos" : "No se pudo conectar con la base de datos"}
      </h2>
      <p className="mt-2 max-w-2xl text-pretty text-dim">
        {missing
          ? "La página está publicada, pero todavía no tiene dónde guardar las lecturas del juego."
          : "Hay una cadena de conexión configurada, pero la base de datos no responde o la rechaza. Revisa que esté activa y que la variable DATABASE_URL sea correcta."}
      </p>
      {missing && (
        <ol className="mt-4 max-w-2xl list-decimal space-y-1.5 pl-5 text-sm text-fg">
          <li>
            En Vercel, abre tu proyecto y ve a <strong>Storage → Create Database → Neon</strong>.
            Créala y pulsa <strong>Connect</strong>.
          </li>
          <li>
            Ve a <strong>Deployments</strong>, abre el menú ⋯ del último despliegue y pulsa{" "}
            <strong>Redeploy</strong>: las variables nuevas solo se aplican a despliegues nuevos.
          </li>
          <li>Cuando termine, vuelve a esta página. Las tablas se crean solas.</li>
        </ol>
      )}
      <button
        type="button"
        onClick={onRetry}
        className="mt-6 h-11 rounded-md bg-gold px-5 font-display font-semibold text-ink transition-colors hover:bg-[#f3c466]"
      >
        Volver a comprobar
      </button>
    </div>
  );
}

function LoadingState({ slow }: { slow: boolean }) {
  return (
    <div role="status">
      <p className="text-dim">
        Cargando ranking…
        {slow && " Está tardando más de lo normal; un momento."}
      </p>
      <div aria-hidden="true" className="mt-5 grid gap-4 lg:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-48 rounded-lg bg-panel motion-safe:animate-pulse" />
        ))}
      </div>
      <div aria-hidden="true" className="mt-10 space-y-2">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <div key={i} className="h-14 rounded-md bg-panel motion-safe:animate-pulse" />
        ))}
      </div>
    </div>
  );
}
