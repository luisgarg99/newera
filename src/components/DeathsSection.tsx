"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  className as classLabel,
  formatCompact,
  formatDateTime,
  formatNumber,
  normalize,
  relativeTime,
} from "@/lib/format";
import type {
  DeathEventRow,
  DeathsReport,
  DeathsWindow,
  PlayerDeathRankRow,
} from "@/lib/deaths";
import type { PlayerRow } from "@/lib/stats";

const POLL_MS = 30_000;
const PAGE_SIZE = 40;

type GuildSortMode = "deaths" | "exp";
type DetailTab = "players" | "feed";
type PlayerSortKey = "deaths" | "expLost" | "levelsLost" | "recent";

const WINDOW_LABELS: Record<DeathsWindow, string> = {
  "24h": "Últimas 24 h",
  "7d": "7 días",
  "30d": "30 días",
  all: "Todo el historial",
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
  boardPlayers: PlayerRow[];
  onSelectPlayer: (player: PlayerRow) => void;
  onInspectGuild: (guildId: number) => void;
};

function toPlayerRowFromRank(
  p: PlayerDeathRankRow,
  fromBoard: PlayerRow | undefined,
): PlayerRow {
  if (fromBoard) return fromBoard;
  return {
    id: p.id,
    rank: p.rank ?? 0,
    name: p.name,
    classId: p.classId,
    level: p.level,
    exp: p.exp,
    lastSeenAt: p.lastSeenAt,
    perHour: 0,
    active: false,
    day: 0,
    week: 0,
    month: 0,
    trackedSince: null,
    schedule: p.schedule,
  };
}

function toPlayerRowFromEvent(
  ev: DeathEventRow,
  fromBoard: PlayerRow | undefined,
): PlayerRow {
  if (fromBoard) return fromBoard;
  return {
    id: ev.playerId,
    rank: ev.rank ?? 0,
    name: ev.playerName,
    classId: ev.classId,
    level: ev.currentLevel,
    exp: ev.expAfter,
    lastSeenAt: ev.occurredAt,
    perHour: 0,
    active: false,
    day: 0,
    week: 0,
    month: 0,
    trackedSince: null,
    schedule: ev.schedule,
  };
}

export function DeathsSection({
  timeZone,
  now,
  boardPlayers,
  onSelectPlayer,
  onInspectGuild,
}: Props) {
  const [windowKey, setWindowKey] = useState<DeathsWindow>("7d");
  const [report, setReport] = useState<DeathsReport | null>(null);
  const [loadError, setLoadError] = useState(false);

  const [guildSort, setGuildSort] = useState<GuildSortMode>("deaths");
  const [showAllGuilds, setShowAllGuilds] = useState(false);

  const [detailTab, setDetailTab] = useState<DetailTab>("players");
  const [playerSort, setPlayerSort] = useState<PlayerSortKey>("deaths");
  const [guildFilter, setGuildFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);

  const detailTopRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/deaths?window=${windowKey}&tz=${encodeURIComponent(timeZone)}`,
        { cache: "no-store" },
      );
      if (!res.ok) throw new Error(String(res.status));
      setReport((await res.json()) as DeathsReport);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [windowKey, timeZone]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const whenVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    const poll = setInterval(whenVisible, POLL_MS);
    document.addEventListener("visibilitychange", whenVisible);
    return () => {
      clearTimeout(first);
      clearInterval(poll);
      document.removeEventListener("visibilitychange", whenVisible);
    };
  }, [load]);

  const boardById = useMemo(
    () => new Map(boardPlayers.map((p) => [p.id, p])),
    [boardPlayers],
  );

  const sortedGuilds = useMemo(() => {
    if (!report) return [];
    const list = [...report.guilds].sort((a, b) =>
      guildSort === "exp"
        ? b.totalExpLost - a.totalExpLost || b.deaths - a.deaths
        : b.deaths - a.deaths || b.totalExpLost - a.totalExpLost,
    );
    return showAllGuilds ? list : list.slice(0, 10);
  }, [report, guildSort, showAllGuilds]);

  const maxGuildDeaths = useMemo(
    () => Math.max(1, ...(report?.guilds.map((g) => g.deaths) ?? [1])),
    [report],
  );

  const maxGuildExpLost = useMemo(
    () => Math.max(1, ...(report?.guilds.map((g) => g.totalExpLost) ?? [1])),
    [report],
  );

  const filteredPlayers = useMemo(() => {
    if (!report) return [];
    const needle = normalize(query);

    const list = report.players.filter((p) => {
      if (guildFilter === "none" && p.guildId != null) return false;
      if (
        guildFilter !== "all" &&
        guildFilter !== "none" &&
        p.guildId !== Number(guildFilter)
      ) {
        return false;
      }
      if (
        needle &&
        !normalize(p.name).includes(needle) &&
        !(p.guildName && normalize(p.guildName).includes(needle))
      ) {
        return false;
      }
      return true;
    });

    return list.sort((a, b) => {
      switch (playerSort) {
        case "expLost":
          return b.totalExpLost - a.totalExpLost || b.deaths - a.deaths;
        case "levelsLost":
          return (
            b.totalLevelsLost - a.totalLevelsLost ||
            b.totalExpLost - a.totalExpLost ||
            b.deaths - a.deaths
          );
        case "recent":
          return Date.parse(b.lastDeathAt) - Date.parse(a.lastDeathAt);
        default:
          return b.deaths - a.deaths || b.totalExpLost - a.totalExpLost;
      }
    });
  }, [report, guildFilter, query, playerSort]);

  const filteredEvents = useMemo(() => {
    if (!report) return [];
    const needle = normalize(query);

    return report.recentDeaths.filter((ev) => {
      if (guildFilter === "none" && ev.guildId != null) return false;
      if (
        guildFilter !== "all" &&
        guildFilter !== "none" &&
        ev.guildId !== Number(guildFilter)
      ) {
        return false;
      }
      if (
        needle &&
        !normalize(ev.playerName).includes(needle) &&
        !(ev.guildName && normalize(ev.guildName).includes(needle))
      ) {
        return false;
      }
      return true;
    });
  }, [report, guildFilter, query]);

  const activeListLen =
    detailTab === "players" ? filteredPlayers.length : filteredEvents.length;
  const pageCount = Math.max(1, Math.ceil(activeListLen / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);

  const visiblePlayers = filteredPlayers.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE,
  );
  const visibleEvents = filteredEvents.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE,
  );

  const selectGuildFilter = (val: string) => {
    setGuildFilter((prev) => (prev === val ? "all" : val));
    setPage(1);
    detailTopRef.current?.scrollIntoView({ block: "start" });
  };

  const clearFilters = () => {
    setGuildFilter("all");
    setQuery("");
    setPage(1);
  };

  if (!report) {
    return loadError ? (
      <div
        role="alert"
        className="rounded-lg border border-line bg-panel px-6 py-10 text-center"
      >
        <h2 className="font-display text-xl font-semibold">
          No se pudo cargar el tracker de muertes
        </h2>
        <p className="mx-auto mt-2 max-w-md text-pretty text-dim">
          Hubo un problema al consultar las pérdidas de experiencia. Inténtalo de nuevo.
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="mt-5 h-11 rounded-md bg-gold px-5 font-display font-semibold text-ink transition-colors hover:bg-[#f3c466]"
        >
          Reintentar
        </button>
      </div>
    ) : (
      <div role="status">
        <p className="text-sm text-dim">Analizando caídas de experiencia y muertes…</p>
        <div
          aria-hidden="true"
          className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-28 rounded-lg bg-panel motion-safe:animate-pulse"
            />
          ))}
        </div>
        <div
          aria-hidden="true"
          className="mt-6 h-72 rounded-lg bg-panel motion-safe:animate-pulse"
        />
      </div>
    );
  }

  const { kpis } = report;
  const maxPlayerExpLost = Math.max(
    1,
    ...report.players.map((p) => p.totalExpLost),
  );

  return (
    <div>
      {/* Header & Window selector */}
      <section
        aria-labelledby="deaths-heading"
        className="rounded-lg border border-line bg-panel p-5 sm:p-6"
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="max-w-2xl">
            <p className="font-display text-xs font-semibold tracking-[0.14em] text-loss uppercase">
              Registro de Bajas · Endora (PvP)
            </p>
            <h2
              id="deaths-heading"
              className="mt-1.5 font-display text-2xl font-bold text-balance sm:text-3xl"
            >
              Tracker de muertes y experiencia perdida
            </h2>
            <p className="mt-2 text-sm text-pretty text-dim sm:text-base">
              Detecta automáticamente cada vez que un jugador muere y pierde experiencia
              bruscamente, quiénes acumulan más muertes y qué gremios están sufriendo más bajas.
            </p>
          </div>

          <div
            role="group"
            aria-label="Ventana de tiempo de muertes"
            className="inline-flex flex-wrap self-start rounded-md border border-line bg-ink p-1"
          >
            {(["24h", "7d", "30d", "all"] as const).map((w) => {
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
                  className={`min-h-9 rounded px-3 text-xs font-medium whitespace-nowrap transition-colors sm:text-sm ${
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
        </div>
      </section>

      {/* 4 KPI cards */}
      <section aria-labelledby="deaths-kpis" className="mt-6">
        <h3 id="deaths-kpis" className="sr-only">
          Resumen de muertes y experiencia perdida
        </h3>
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-line bg-panel p-5">
            <dt className="text-sm text-dim">Muertes detectadas</dt>
            <dd className="mt-1.5 font-display text-2xl font-bold text-loss tabular-nums">
              {formatNumber(kpis.totalDeaths)}{" "}
              <span className="font-sans text-sm font-normal text-dim">
                ({formatNumber(kpis.distinctPlayers)} jugadores)
              </span>
            </dd>
            <p className="mt-2 text-sm text-dim tabular-nums">
              −{formatCompact(kpis.totalExpLost)} EXP
              {kpis.totalLevelsLost > 0 &&
                ` · −${formatNumber(kpis.totalLevelsLost)} niveles`}
            </p>
          </div>

          <div className="rounded-lg border border-line bg-panel p-5">
            <dt className="text-sm text-dim">Jugador con más muertes</dt>
            {kpis.topDyingPlayer ? (
              <>
                <dd className="mt-1.5 flex items-baseline justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const p = report.players.find(
                        (x) => x.id === kpis.topDyingPlayer?.playerId,
                      );
                      if (p) onSelectPlayer(toPlayerRowFromRank(p, boardById.get(p.id)));
                    }}
                    className="truncate text-left font-display text-xl font-bold text-fg underline-offset-4 hover:text-gold hover:underline"
                  >
                    {kpis.topDyingPlayer.playerName}
                  </button>
                  <span className="shrink-0 rounded bg-loss/20 px-2 py-0.5 font-display text-sm font-bold text-loss tabular-nums">
                    {kpis.topDyingPlayer.deaths} muertes
                  </span>
                </dd>
                <p className="mt-2 truncate text-sm text-loss tabular-nums">
                  −{formatNumber(kpis.topDyingPlayer.totalExpLost)} EXP
                  {kpis.topDyingPlayer.guildName && (
                    <span className="text-dim">
                      {" "}
                      · {kpis.topDyingPlayer.guildName}
                    </span>
                  )}
                </p>
              </>
            ) : (
              <dd className="mt-1.5 font-display text-xl font-bold text-dim">
                Sin muertes
              </dd>
            )}
          </div>

          <div className="rounded-lg border border-line bg-panel p-5">
            <dt className="text-sm text-dim">Gremio con más bajas</dt>
            {kpis.topDyingGuild ? (
              <>
                <dd className="mt-1.5 flex items-baseline justify-between gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      selectGuildFilter(
                        kpis.topDyingGuild!.guildId != null
                          ? String(kpis.topDyingGuild!.guildId)
                          : "none",
                      )
                    }
                    className="truncate text-left font-display text-xl font-bold text-fg underline-offset-4 hover:text-gold hover:underline"
                  >
                    {kpis.topDyingGuild.guildName}
                  </button>
                  <span className="shrink-0 rounded bg-loss/20 px-2 py-0.5 font-display text-sm font-bold text-loss tabular-nums">
                    {kpis.topDyingGuild.deaths} muertes
                  </span>
                </dd>
                <p className="mt-2 text-sm text-loss tabular-nums">
                  −{formatCompact(kpis.topDyingGuild.totalExpLost)} EXP{" "}
                  <span className="text-dim">
                    ({kpis.topDyingGuild.playersAffected} miembros)
                  </span>
                </p>
              </>
            ) : (
              <dd className="mt-1.5 font-display text-xl font-bold text-dim">
                Sin bajas
              </dd>
            )}
          </div>

          <div className="rounded-lg border border-line bg-panel p-5">
            <dt className="text-sm text-dim">Mayor pérdida en una muerte</dt>
            {kpis.biggestHit ? (
              <>
                <dd className="mt-1.5 truncate font-display text-xl font-bold text-loss tabular-nums">
                  −{formatNumber(kpis.biggestHit.expLost)} EXP
                </dd>
                <p className="mt-2 truncate text-sm text-dim">
                  <span className="font-medium text-fg">
                    {kpis.biggestHit.playerName}
                  </span>
                  {kpis.biggestHit.levelsLost > 0 &&
                    ` (−${kpis.biggestHit.levelsLost} nv.)`}
                  {" · "}
                  {relativeTime(kpis.biggestHit.occurredAt, now)}
                </p>
              </>
            ) : (
              <dd className="mt-1.5 font-display text-xl font-bold text-dim">
                Sin registros
              </dd>
            )}
          </div>
        </dl>
      </section>

      {/* Guilds Death & EXP Loss Visualizer */}
      <section aria-labelledby="deaths-guilds-heading" className="mt-10">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h3
              id="deaths-guilds-heading"
              className="font-display text-xl font-semibold"
            >
              Gremios que más mueren y pierden experiencia
            </h3>
            <p className="mt-1 text-sm text-dim">
              Comparativa de bajas acumuladas y sangrado de experiencia por gremio (pulsa un
              gremio para filtrar sus muertes)
            </p>
          </div>

          <div
            role="group"
            aria-label="Ordenar gremios por"
            className="inline-flex self-start rounded-md border border-line bg-panel p-1"
          >
            {(
              [
                ["deaths", "Más muertes"],
                ["exp", "Más EXP perdida"],
              ] as const
            ).map(([key, label]) => {
              const active = guildSort === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setGuildSort(key)}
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

        {sortedGuilds.length === 0 ? (
          <p className="mt-4 rounded-lg border border-dashed border-line px-5 py-8 text-center text-sm text-dim">
            No se han registrado muertes en este período.
          </p>
        ) : (
          <>
            <ul className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
              {sortedGuilds.map((g, idx) => {
                const filterVal = g.guildId != null ? String(g.guildId) : "none";
                const isSelected = guildFilter === filterVal;
                const deathsPct = Math.max(
                  5,
                  Math.round((g.deaths / maxGuildDeaths) * 100),
                );
                const expPct = Math.max(
                  5,
                  Math.round((g.totalExpLost / maxGuildExpLost) * 100),
                );

                return (
                  <li
                    key={filterVal}
                    className={`min-w-0 rounded-lg border p-4 transition-colors ${
                      isSelected
                        ? "border-gold bg-gold/10"
                        : "border-line bg-panel hover:border-dim/60"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-display text-sm font-bold text-dim tabular-nums">
                            #{idx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => selectGuildFilter(filterVal)}
                            className="truncate text-left font-display text-lg font-bold text-fg underline-offset-4 hover:text-gold hover:underline"
                          >
                            {g.guildName}
                          </button>
                        </div>
                        <p className="mt-0.5 text-xs text-dim tabular-nums">
                          {formatNumber(g.playersAffected)}{" "}
                          {g.playersAffected === 1
                            ? "miembro afectado"
                            : "miembros afectados"}
                          {g.totalLevelsLost > 0 &&
                            ` · −${formatNumber(g.totalLevelsLost)} niveles`}
                          {g.topVictim &&
                            ` · más castigado: ${g.topVictim.name} (${g.topVictim.deaths})`}
                        </p>
                      </div>

                      <div className="shrink-0 text-right tabular-nums">
                        <span className="inline-flex items-center rounded bg-loss/20 px-2 py-0.5 font-display text-sm font-bold text-loss">
                          {formatNumber(g.deaths)}{" "}
                          {g.deaths === 1 ? "muerte" : "muertes"}
                        </span>
                        <span className="mt-1 block font-display text-sm font-semibold text-loss">
                          −{formatCompact(g.totalExpLost)} EXP
                        </span>
                      </div>
                    </div>

                    {/* Visual comparison bars: Deaths & EXP Lost */}
                    <div className="mt-3 space-y-2 text-xs">
                      <div>
                        <div className="flex justify-between text-dim tabular-nums">
                          <span>Cantidad de muertes</span>
                          <span>{formatNumber(g.deaths)}</span>
                        </div>
                        <div
                          aria-hidden="true"
                          className="mt-1 h-1.5 overflow-hidden rounded-full bg-raised"
                        >
                          <div
                            className="h-full rounded-full bg-loss"
                            style={{ width: `${deathsPct}%` }}
                          />
                        </div>
                      </div>

                      <div>
                        <div className="flex justify-between text-dim tabular-nums">
                          <span>Experiencia total perdida</span>
                          <span>−{formatNumber(g.totalExpLost)} EXP</span>
                        </div>
                        <div
                          aria-hidden="true"
                          className="mt-1 h-1.5 overflow-hidden rounded-full bg-raised"
                        >
                          <div
                            className="h-full rounded-full bg-gold"
                            style={{ width: `${expPct}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-line/60 pt-2.5 text-xs">
                      <button
                        type="button"
                        onClick={() => selectGuildFilter(filterVal)}
                        className="font-medium text-gold underline decoration-gold/40 underline-offset-4 hover:decoration-gold"
                      >
                        {isSelected ? "Quitar filtro de este gremio" : "Filtrar bajas de este gremio"}
                      </button>
                      {g.guildId != null && (
                        <button
                          type="button"
                          onClick={() => onInspectGuild(g.guildId!)}
                          className="text-dim hover:text-fg"
                        >
                          Ver plantilla →
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>

            {report.guilds.length > 10 && (
              <div className="mt-4">
                <button
                  type="button"
                  onClick={() => setShowAllGuilds((s) => !s)}
                  className="h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised"
                >
                  {showAllGuilds
                    ? "Mostrar solo el top 10 de gremios"
                    : `Ver los ${formatNumber(report.guilds.length)} gremios con bajas`}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* Player Death Leaderboard & Live Death Log */}
      <section aria-labelledby="deaths-detail-heading" className="mt-10 sm:mt-12">
        <div ref={detailTopRef} className="scroll-mt-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3
                id="deaths-detail-heading"
                className="font-display text-xl font-semibold"
              >
                {detailTab === "players"
                  ? "Ranking de jugadores con más muertes y EXP perdida"
                  : "Bitácora de muertes recientes"}
              </h3>
              <p className="mt-1 text-sm text-dim" role="status">
                {detailTab === "players"
                  ? `${formatNumber(filteredPlayers.length)} jugadores con muertes registradas`
                  : `${formatNumber(filteredEvents.length)} muertes registradas`}
                {guildFilter !== "all" && (
                  <>
                    {" · "}
                    <button
                      type="button"
                      onClick={() => setGuildFilter("all")}
                      className="text-gold underline underline-offset-4"
                    >
                      Quitar filtro de gremio
                    </button>
                  </>
                )}
              </p>
            </div>

            <div
              role="group"
              aria-label="Vista de jugadores o bitácora"
              className="inline-flex self-start rounded-md border border-line bg-panel p-1"
            >
              <button
                type="button"
                aria-pressed={detailTab === "players"}
                onClick={() => {
                  setDetailTab("players");
                  setPage(1);
                }}
                className={`min-h-9 rounded px-3 text-xs font-medium whitespace-nowrap transition-colors sm:text-sm ${
                  detailTab === "players"
                    ? "bg-gold font-display font-semibold text-ink"
                    : "text-dim hover:text-fg"
                }`}
              >
                Ranking por jugador ({report.players.length})
              </button>
              <button
                type="button"
                aria-pressed={detailTab === "feed"}
                onClick={() => {
                  setDetailTab("feed");
                  setPage(1);
                }}
                className={`min-h-9 rounded px-3 text-xs font-medium whitespace-nowrap transition-colors sm:text-sm ${
                  detailTab === "feed"
                    ? "bg-gold font-display font-semibold text-ink"
                    : "text-dim hover:text-fg"
                }`}
              >
                Muertes recientes ({report.recentDeaths.length})
              </button>
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_14rem_15rem]">
          <div>
            <label htmlFor="deaths-search" className="sr-only">
              Buscar jugador o gremio
            </label>
            <input
              id="deaths-search"
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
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
              <label htmlFor="deaths-guild-select" className="sr-only">
                Filtrar por gremio
              </label>
              <select
                id="deaths-guild-select"
                value={guildFilter}
                onChange={(e) => {
                  setGuildFilter(e.target.value);
                  setPage(1);
                }}
                className={controlClass}
              >
                <option value="all">Gremio: todos</option>
                {report.guilds.map((g) => {
                  const val = g.guildId != null ? String(g.guildId) : "none";
                  return (
                    <option key={val} value={val}>
                      {g.guildName} ({g.deaths} muertes)
                    </option>
                  );
                })}
              </select>
            </div>

            <div>
              <label htmlFor="deaths-player-sort" className="sr-only">
                Ordenar jugadores por
              </label>
              <select
                id="deaths-player-sort"
                value={playerSort}
                disabled={detailTab === "feed"}
                onChange={(e) => {
                  setPlayerSort(e.target.value as PlayerSortKey);
                  setPage(1);
                }}
                className={`${controlClass} disabled:opacity-50`}
              >
                <option value="deaths">Orden: más muertes</option>
                <option value="expLost">Orden: más EXP perdida</option>
                <option value="levelsLost">Orden: más niveles perdidos</option>
                <option value="recent">Orden: muerte más reciente</option>
              </select>
            </div>
          </div>
        </div>

        {activeListLen === 0 ? (
          <div className="mt-4 rounded-lg border border-dashed border-line px-5 py-10 text-center">
            <p className="font-medium">
              Ningún registro coincide con los filtros activos
            </p>
            <button
              type="button"
              onClick={clearFilters}
              className="mt-4 h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised"
            >
              Quitar filtros
            </button>
          </div>
        ) : detailTab === "players" ? (
          <>
            {/* Desktop Player Deaths Ranking Table */}
            <table className="mt-4 hidden w-full border-collapse md:table">
              <caption className="sr-only">
                Ranking de jugadores por cantidad de muertes y experiencia perdida acumulada
              </caption>
              <thead>
                <tr className="text-sm text-dim">
                  <th scope="col" className={`${thBase} pl-2 text-left`}>
                    #
                  </th>
                  <th scope="col" className={`${thBase} w-full text-left`}>
                    Jugador
                  </th>
                  <th scope="col" className={`${thBase} text-right`}>
                    Muertes
                  </th>
                  <th scope="col" className={`${thBase} text-right`}>
                    EXP perdida acumulada
                  </th>
                  <th scope="col" className={`${thBase} hidden text-right lg:table-cell`}>
                    Peor caída
                  </th>
                  <th scope="col" className={`${thBase} pr-2 text-right`}>
                    Última muerte
                  </th>
                </tr>
              </thead>
              <tbody>
                {visiblePlayers.map((p, i) => {
                  const pos = (currentPage - 1) * PAGE_SIZE + i + 1;
                  const barPct = Math.max(
                    4,
                    Math.round((p.totalExpLost / maxPlayerExpLost) * 100),
                  );
                  return (
                    <tr
                      key={p.id}
                      onClick={() =>
                        onSelectPlayer(toPlayerRowFromRank(p, boardById.get(p.id)))
                      }
                      className="cursor-pointer border-b border-line/60 transition-colors hover:bg-panel"
                    >
                      <td
                        className={`py-3 pr-3 pl-2 font-display font-semibold tabular-nums ${
                          pos <= 3 ? "text-loss" : "text-dim"
                        }`}
                      >
                        {pos}
                      </td>
                      <td className="w-full max-w-0 px-3 py-3">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectPlayer(
                              toPlayerRowFromRank(p, boardById.get(p.id)),
                            );
                          }}
                          className="block max-w-full truncate rounded-sm text-left font-medium underline-offset-4 hover:underline"
                        >
                          {p.name}
                        </button>
                        <span className="mt-0.5 block truncate text-sm text-dim">
                          {classLabel(p.classId)} · Nv. {formatNumber(p.level)}
                          {p.guildName && (
                            <span className="text-fg/85"> · {p.guildName}</span>
                          )}
                          {p.schedule && (
                            <span className="text-gold/90">
                              {" "}
                              · Horario: {p.schedule.range} ({p.schedule.period})
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                        <span className="inline-flex items-center rounded bg-loss/20 px-2.5 py-0.5 font-display font-bold text-loss">
                          {formatNumber(p.deaths)}
                        </span>
                        {p.totalLevelsLost > 0 && (
                          <span className="mt-0.5 block text-xs text-loss">
                            −{formatNumber(p.totalLevelsLost)}{" "}
                            {p.totalLevelsLost === 1 ? "nivel" : "niveles"}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                        <span className="font-display font-semibold text-loss">
                          −{formatNumber(p.totalExpLost)}
                        </span>
                        <span
                          aria-hidden="true"
                          className="mt-1 ml-auto block h-1 w-28 overflow-hidden rounded-full bg-raised"
                        >
                          <span
                            className="block h-full rounded-full bg-loss"
                            style={{ width: `${barPct}%` }}
                          />
                        </span>
                      </td>
                      <td className="hidden px-3 py-3 text-right text-sm whitespace-nowrap text-dim tabular-nums lg:table-cell">
                        −{formatCompact(p.maxSingleLoss)}
                      </td>
                      <td className="py-3 pr-2 pl-3 text-right text-sm whitespace-nowrap text-dim">
                        <span className="block text-fg">
                          {relativeTime(p.lastDeathAt, now)}
                        </span>
                        <span className="block text-xs">
                          {formatDateTime(p.lastDeathAt)}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Mobile Player Deaths Cards */}
            <ul className="mt-4 divide-y divide-line/60 border-y border-line/60 md:hidden">
              {visiblePlayers.map((p, i) => {
                const pos = (currentPage - 1) * PAGE_SIZE + i + 1;
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() =>
                        onSelectPlayer(toPlayerRowFromRank(p, boardById.get(p.id)))
                      }
                      className="-mx-2 block w-[calc(100%+1rem)] rounded-md px-2 py-3.5 text-left transition-colors active:bg-panel"
                    >
                      <span className="flex items-baseline gap-3">
                        <span
                          className={`w-7 shrink-0 font-display font-semibold tabular-nums ${
                            pos <= 3 ? "text-loss" : "text-dim"
                          }`}
                        >
                          {pos}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-fg">
                            {p.name}
                          </span>
                          <span className="block truncate text-xs text-dim">
                            {classLabel(p.classId)} · Nv. {formatNumber(p.level)}
                            {p.guildName && ` · ${p.guildName}`}
                          </span>
                          {p.schedule && (
                            <span className="mt-0.5 block text-xs text-gold/90">
                              Horario: {p.schedule.range} ({p.schedule.period})
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 text-right tabular-nums">
                          <span className="inline-flex rounded bg-loss/20 px-2 py-0.5 font-display text-xs font-bold text-loss">
                            {formatNumber(p.deaths)}{" "}
                            {p.deaths === 1 ? "muerte" : "muertes"}
                          </span>
                          <span className="mt-1 block font-display text-sm font-semibold text-loss">
                            −{formatCompact(p.totalExpLost)} EXP
                          </span>
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <>
            {/* Desktop Live Deaths Feed Table */}
            <table className="mt-4 hidden w-full border-collapse md:table">
              <caption className="sr-only">
                Bitácora cronológica de muertes y pérdidas de experiencia
              </caption>
              <thead>
                <tr className="text-sm text-dim">
                  <th scope="col" className={`${thBase} pl-2 text-left`}>
                    Jugador
                  </th>
                  <th scope="col" className={`${thBase} text-left`}>
                    Gremio
                  </th>
                  <th scope="col" className={`${thBase} text-right`}>
                    Nivel
                  </th>
                  <th scope="col" className={`${thBase} text-right`}>
                    EXP perdida
                  </th>
                  <th scope="col" className={`${thBase} pr-2 text-right`}>
                    Cuándo
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleEvents.map((ev) => (
                  <tr
                    key={ev.id}
                    onClick={() =>
                      onSelectPlayer(
                        toPlayerRowFromEvent(ev, boardById.get(ev.playerId)),
                      )
                    }
                    className="cursor-pointer border-b border-line/60 transition-colors hover:bg-panel"
                  >
                    <td className="py-3 pr-3 pl-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectPlayer(
                            toPlayerRowFromEvent(ev, boardById.get(ev.playerId)),
                          );
                        }}
                        className="font-medium text-fg underline-offset-4 hover:underline"
                      >
                        {ev.playerName}
                      </button>
                      <span className="mt-0.5 block text-xs text-dim">
                        {classLabel(ev.classId)}
                        {ev.rank != null && ` · #${formatNumber(ev.rank)} global`}
                        {ev.schedule &&
                          ` · Horario: ${ev.schedule.range} (${ev.schedule.period})`}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-sm whitespace-nowrap">
                      {ev.guildName ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (ev.guildId != null) {
                              selectGuildFilter(String(ev.guildId));
                            }
                          }}
                          className="text-fg hover:text-gold hover:underline"
                        >
                          {ev.guildName}
                        </button>
                      ) : (
                        <span className="text-dim">Sin gremio</span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                      {ev.levelsLost > 0 ? (
                        <span className="font-medium text-loss">
                          {formatNumber(ev.levelBefore)} →{" "}
                          {formatNumber(ev.levelAfter)} (−{ev.levelsLost})
                        </span>
                      ) : (
                        <span>Nv. {formatNumber(ev.levelAfter)}</span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                      <span className="font-display font-semibold text-loss">
                        −{formatNumber(ev.expLost)}
                      </span>
                      <span className="block text-xs text-dim">
                        −{ev.pctLost}% de su EXP
                      </span>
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
                ))}
              </tbody>
            </table>

            {/* Mobile Live Deaths Feed Cards */}
            <ul className="mt-4 divide-y divide-line/60 border-y border-line/60 md:hidden">
              {visibleEvents.map((ev) => (
                <li key={ev.id}>
                  <button
                    type="button"
                    onClick={() =>
                      onSelectPlayer(
                        toPlayerRowFromEvent(ev, boardById.get(ev.playerId)),
                      )
                    }
                    className="-mx-2 block w-[calc(100%+1rem)] rounded-md px-2 py-3.5 text-left transition-colors active:bg-panel"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <span className="block truncate font-medium text-fg">
                          {ev.playerName}
                        </span>
                        <span className="block truncate text-xs text-dim">
                          {classLabel(ev.classId)} ·{" "}
                          {ev.levelsLost > 0
                            ? `Nv. ${ev.levelBefore} → ${ev.levelAfter} (−${ev.levelsLost})`
                            : `Nv. ${ev.levelAfter}`}
                          {ev.guildName && ` · ${ev.guildName}`}
                        </span>
                      </div>
                      <div className="shrink-0 text-right tabular-nums">
                        <span className="block font-display text-sm font-bold text-loss">
                          −{formatCompact(ev.expLost)} EXP
                        </span>
                        <span className="block text-xs text-dim">
                          {relativeTime(ev.occurredAt, now)}
                        </span>
                      </div>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        {pageCount > 1 && (
          <nav
            aria-label="Paginación de muertes"
            className="mt-6 flex items-center justify-between gap-3"
          >
            <button
              type="button"
              onClick={() => {
                setPage(currentPage - 1);
                detailTopRef.current?.scrollIntoView({ block: "start" });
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
                detailTopRef.current?.scrollIntoView({ block: "start" });
              }}
              disabled={currentPage >= pageCount}
              className={pagerClass}
            >
              Siguiente
            </button>
          </nav>
        )}
      </section>
    </div>
  );
}
