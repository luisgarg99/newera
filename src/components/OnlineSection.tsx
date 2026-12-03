"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DiscordSyncCard } from "@/components/DiscordSyncCard";
import {
  className as classLabel,
  formatClock,
  formatDuration,
  formatGain,
  formatNumber,
  gainTone,
  normalize,
  relativeTime,
} from "@/lib/format";
import type { OnlinePlayer, OnlineReport } from "@/lib/online";
import type { PlayerRow } from "@/lib/stats";

const POLL_MS = 30_000;
const PAGE_SIZE = 50;

type ViewFilter = "all" | "online";
type SortKey = "today" | "session" | "level" | "exp";

const controlClass =
  "h-11 w-full rounded-md border border-line bg-panel px-3 text-base text-fg placeholder:text-dim/80 transition-colors hover:border-dim/60";

const thBase =
  "sticky top-0 z-10 border-b border-line bg-ink px-3 py-3 font-medium whitespace-nowrap";

const pagerClass =
  "h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent";

type Props = {
  timeZone: string;
  now: number;
  /** Players from the main ranking, used for EXP today / EXP/h and the player sheet. */
  boardPlayers: PlayerRow[];
  onSelectPlayer: (player: PlayerRow) => void;
};

function LiveDot({ size = "md" }: { size?: "sm" | "md" }) {
  const box = size === "sm" ? "size-2" : "size-2.5";
  return (
    <span aria-hidden="true" className={`relative inline-flex shrink-0 ${box}`}>
      <span className="absolute inline-flex size-full rounded-full bg-gain opacity-60 motion-safe:animate-ping" />
      <span className={`relative inline-flex rounded-full bg-gain ${box}`} />
    </span>
  );
}

function toPlayerRow(p: OnlinePlayer, fromBoard: PlayerRow | undefined): PlayerRow {
  return (
    fromBoard ?? {
      id: p.id,
      rank: p.rank,
      name: p.name,
      classId: p.classId,
      level: p.level,
      exp: 0,
      lastSeenAt: p.lastSeenAt,
      perHour: 0,
      active: false,
      day: 0,
      week: 0,
      month: 0,
      trackedSince: null,
      schedule: p.schedule,
    }
  );
}

const hourRange = (start: string, end: string) => `${formatClock(start)}–${formatClock(end)}`;

export function OnlineSection({ timeZone, now, boardPlayers, onSelectPlayer }: Props) {
  const [report, setReport] = useState<OnlineReport | null>(null);
  const [loadError, setLoadError] = useState(false);

  const [view, setView] = useState<ViewFilter>("all");
  const [guildFilter, setGuildFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("today");
  const [page, setPage] = useState(1);
  const listTop = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/online?tz=${encodeURIComponent(timeZone)}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(String(res.status));
      setReport((await res.json()) as OnlineReport);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [timeZone]);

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

  const boardById = useMemo(() => new Map(boardPlayers.map((p) => [p.id, p])), [boardPlayers]);

  const maxSeconds = useMemo(
    () => Math.max(1, ...(report?.players.map((p) => p.secondsToday) ?? [0])),
    [report],
  );

  const sorted = useMemo(() => {
    if (!report) return [];
    const needle = normalize(query);
    const list = report.players.filter((p) => {
      if (view === "online" && !p.online) return false;
      if (guildFilter === "none" && p.guildId != null) return false;
      if (guildFilter !== "all" && guildFilter !== "none" && p.guildId !== Number(guildFilter)) {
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

    const expOf = (p: OnlinePlayer) => boardById.get(p.id)?.day ?? -1e15;
    return [...list].sort((a, b) => {
      switch (sort) {
        case "session":
          return (
            Number(b.online) - Number(a.online) ||
            (b.sessionSeconds ?? -1) - (a.sessionSeconds ?? -1) ||
            b.secondsToday - a.secondsToday
          );
        case "level":
          return b.level - a.level || b.secondsToday - a.secondsToday;
        case "exp":
          return expOf(b) - expOf(a) || b.secondsToday - a.secondsToday;
        default:
          return (
            b.secondsToday - a.secondsToday ||
            Number(b.online) - Number(a.online) ||
            (b.sessionSeconds ?? 0) - (a.sessionSeconds ?? 0)
          );
      }
    });
  }, [report, query, view, guildFilter, sort, boardById]);

  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visible = sorted.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const openPlayer = (p: OnlinePlayer) => onSelectPlayer(toPlayerRow(p, boardById.get(p.id)));

  const filterByGuild = (value: string) => {
    setGuildFilter((prev) => (prev === value ? "all" : value));
    setPage(1);
    listTop.current?.scrollIntoView({ block: "start" });
  };

  const goToPage = (next: number) => {
    setPage(next);
    listTop.current?.scrollIntoView({ block: "start" });
  };

  const clearFilters = () => {
    setQuery("");
    setGuildFilter("all");
    setView("all");
    setPage(1);
  };

  if (!report) {
    return loadError ? (
      <div role="alert" className="rounded-lg border border-line bg-panel px-6 py-10 text-center">
        <h2 className="font-display text-xl font-semibold">
          No se pudo cargar la lista de jugadores en línea
        </h2>
        <p className="mx-auto mt-2 max-w-md text-pretty text-dim">
          Hubo un problema al conectar con el servidor. Inténtalo de nuevo.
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
        <p className="text-sm text-dim">Cargando jugadores en línea…</p>
        <div aria-hidden="true" className="mt-4 h-40 rounded-lg bg-panel motion-safe:animate-pulse" />
        <div aria-hidden="true" className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-28 rounded-lg bg-panel motion-safe:animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const { summary, tracking } = report;
  const resetSeconds = Math.max(0, (Date.parse(report.day.end) - now) / 1000);
  const partialDay =
    tracking.since != null && Date.parse(tracking.since) > Date.parse(report.day.start);
  const maxHourPlayers = Math.max(1, ...report.hours.map((h) => h.players ?? 0));
  const guildRows = report.guilds.filter((g) => g.online > 0).slice(0, 8);
  const maxGuildOnline = Math.max(1, ...guildRows.map((g) => g.online));
  const filtersActive = view !== "all" || guildFilter !== "all" || query.trim() !== "";

  return (
    <div>
      {/* Header */}
      <section
        aria-labelledby="online-heading"
        className="rounded-lg border border-line bg-panel p-5 sm:p-6"
      >
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="max-w-2xl">
            <p className="flex items-center gap-2 font-display text-xs font-semibold tracking-[0.14em] text-gold uppercase">
              <LiveDot size="sm" />
              Actividad en vivo · Endora (PvP)
            </p>
            <h2
              id="online-heading"
              className="mt-1.5 font-display text-2xl font-bold text-balance sm:text-3xl"
            >
              Jugadores en línea y horas jugadas hoy
            </h2>
            <p className="mt-2 text-sm text-pretty text-dim sm:text-base">
              Ranking diario de tiempo de juego: el #1 es quien más horas lleva jugando hoy. Se
              reinicia cada día a las 00:00 de tu hora local.
            </p>
          </div>

          <dl className="grid shrink-0 grid-cols-2 gap-x-8 gap-y-1 text-sm lg:text-right">
            <div>
              <dt className="text-dim">Se reinicia en</dt>
              <dd className="font-display text-lg font-semibold text-fg tabular-nums">
                {formatDuration(resetSeconds)}
              </dd>
            </div>
            <div>
              <dt className="text-dim">Última lectura</dt>
              <dd className="font-display text-lg font-semibold text-fg tabular-nums">
                {tracking.lastScanAt ? formatClock(tracking.lastScanAt) : "—"}
                <span className="ml-1.5 font-sans text-xs font-normal text-dim">cada 5 min</span>
              </dd>
            </div>
          </dl>
        </div>

        {(tracking.stale || partialDay) && (
          <div className="mt-4 space-y-2 border-t border-line/70 pt-4 text-sm">
            {tracking.stale && (
              <p role="status" className="text-loss">
                {tracking.lastScanAt
                  ? `La última lectura del juego es de ${relativeTime(tracking.lastScanAt, now)}, así que ahora no se marca a nadie como en línea. La lista se actualizará sola con la siguiente lectura.`
                  : "Todavía no hay ninguna lectura del juego. La lista se llenará sola en unos minutos."}
              </p>
            )}
            {partialDay && tracking.since && (
              <p className="text-pretty text-dim">
                Hoy las horas cuentan desde las{" "}
                <span className="font-medium text-fg">{formatClock(tracking.since)}</span>, cuando
                empezó el registro de conexiones. A partir de las 00:00 se registra el día
                completo.
              </p>
            )}
          </div>
        )}
      </section>

      {/* Discord Channel Live Sync */}
      <DiscordSyncCard timeZone={timeZone} now={now} guilds={report.guilds} />

      {/* KPIs */}
      <section aria-labelledby="online-kpis" className="mt-6">
        <h3 id="online-kpis" className="sr-only">
          Resumen de conexiones de hoy
        </h3>
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-line bg-panel p-5">
            <dt className="flex items-center gap-2 text-sm text-dim">
              {summary.onlineNow > 0 && <LiveDot size="sm" />}
              En línea ahora
            </dt>
            <dd
              className={`mt-1.5 font-display text-3xl font-bold tabular-nums ${
                summary.onlineNow > 0 ? "text-gain" : "text-fg"
              }`}
            >
              {formatNumber(summary.onlineNow)}
            </dd>
            <p className="mt-2 text-sm text-dim">
              {summary.onlineNow > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setView("online");
                    setPage(1);
                    listTop.current?.scrollIntoView({ block: "start" });
                  }}
                  className="text-left text-gain underline decoration-gain/40 underline-offset-4 hover:decoration-gain"
                >
                  Ver quién está conectado
                </button>
              ) : (
                "Nadie conectado en la última lectura"
              )}
            </p>
          </div>

          <div className="rounded-lg border border-line bg-panel p-5">
            <dt className="text-sm text-dim">Jugaron hoy</dt>
            <dd className="mt-1.5 font-display text-3xl font-bold text-fg tabular-nums">
              {formatNumber(summary.playedToday)}
            </dd>
            <p className="mt-2 text-sm text-dim">
              {summary.totalSecondsToday > 0
                ? `Media de ${formatDuration(summary.avgSecondsToday)} por jugador`
                : "Aún sin tiempo registrado hoy"}
            </p>
          </div>

          <div className="rounded-lg border border-line bg-panel p-5">
            <dt className="text-sm text-dim">Más horas hoy</dt>
            {summary.top ? (
              <>
                <dd className="mt-1.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      const top = report.players.find((p) => p.id === summary.top?.id);
                      if (top) openPlayer(top);
                    }}
                    className="block max-w-full truncate text-left font-display text-xl font-bold text-fg underline-offset-4 hover:text-gold hover:underline"
                  >
                    {summary.top.name}
                  </button>
                  <span className="font-display text-lg font-semibold text-gold tabular-nums">
                    {formatDuration(summary.top.secondsToday)}
                  </span>
                </dd>
                <p className="mt-1 text-sm text-dim">
                  {summary.top.online ? (
                    <span className="text-gain">Sigue en línea</span>
                  ) : (
                    "Ya se desconectó"
                  )}
                </p>
              </>
            ) : (
              <dd className="mt-1.5 font-display text-xl font-bold text-dim">Sin datos todavía</dd>
            )}
          </div>

          <div className="rounded-lg border border-line bg-panel p-5">
            <dt className="text-sm text-dim">Hora pico de hoy</dt>
            {summary.peakHour ? (
              <>
                <dd className="mt-1.5 font-display text-2xl font-bold text-fg tabular-nums">
                  {hourRange(summary.peakHour.start, summary.peakHour.end)}
                </dd>
                <p className="mt-2 text-sm text-dim tabular-nums">
                  {formatNumber(summary.peakHour.players)} jugadores conectados
                </p>
              </>
            ) : (
              <dd className="mt-1.5 font-display text-xl font-bold text-dim">Sin datos todavía</dd>
            )}
          </div>
        </dl>
      </section>

      {/* Hourly activity + online by guild */}
      <section
        aria-labelledby="online-activity"
        className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
      >
        <h3 id="online-activity" className="sr-only">
          Actividad por hora y conectados por gremio
        </h3>

        <article className="flex flex-col rounded-lg border border-line bg-panel p-5">
          <header className="flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="font-display text-lg font-semibold">Conectados por hora</h4>
            <p className="text-sm text-dim">Hoy, en tu hora local</p>
          </header>
          {report.hours.some((h) => (h.players ?? 0) > 0) ? (
            <div
              role="img"
              aria-label={
                summary.peakHour
                  ? `Jugadores conectados por hora hoy. Pico: ${hourRange(summary.peakHour.start, summary.peakHour.end)} con ${summary.peakHour.players} jugadores.`
                  : "Jugadores conectados por hora hoy."
              }
              className="mt-4 flex flex-1 flex-col"
            >
              <p className="mb-1 text-xs text-dim tabular-nums">
                máx. {formatNumber(maxHourPlayers)} jugadores
              </p>
              <div className="relative flex min-h-32 flex-1 items-stretch gap-[2px] sm:gap-1">
                {report.hours.map((h, i) => {
                  const current = i === report.hours.length - 1;
                  const value = h.players ?? 0;
                  return (
                    <div
                      key={h.start}
                      className="relative flex-1"
                      title={
                        h.players == null
                          ? `${hourRange(h.start, h.end)}: sin datos (antes del registro)`
                          : `${hourRange(h.start, h.end)}: ${h.players} jugadores${current ? " (en curso)" : ""}`
                      }
                    >
                      {h.players == null ? (
                        <div className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-line" />
                      ) : (
                        <div
                          className={`absolute inset-x-0 bottom-0 rounded-t-sm ${current ? "bg-gold" : "bg-gain"}`}
                          style={{ height: `${Math.max((value / maxHourPlayers) * 100, 3)}%` }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="mt-1.5 flex justify-between text-xs text-dim">
                <span>{formatClock(report.hours[0].start)}</span>
                <span>ahora</span>
              </div>
            </div>
          ) : (
            <p className="mt-4 flex-1 rounded-lg border border-dashed border-line p-4 text-sm text-pretty text-dim">
              Las barras aparecerán en cuanto se registren conexiones hoy. Cada lectura de 5
              minutos suma a la hora en curso.
            </p>
          )}
        </article>

        <article className="flex flex-col rounded-lg border border-line bg-panel p-5">
          <header className="flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="font-display text-lg font-semibold">En línea por gremio</h4>
            <p className="text-sm text-dim">Pulsa uno para filtrar</p>
          </header>
          {guildRows.length === 0 ? (
            <p className="mt-4 flex-1 rounded-lg border border-dashed border-line p-4 text-sm text-dim">
              No hay jugadores conectados en este momento.
            </p>
          ) : (
            <ul className="mt-3 space-y-1">
              {guildRows.map((g) => {
                const value = g.id == null ? "none" : String(g.id);
                const active = guildFilter === value;
                return (
                  <li key={value}>
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => filterByGuild(value)}
                      className={`-mx-2 block w-[calc(100%+1rem)] rounded-md px-2 py-2 text-left transition-colors ${
                        active ? "bg-gold/15" : "hover:bg-raised"
                      }`}
                    >
                      <span className="flex items-baseline justify-between gap-3 text-sm">
                        <span
                          className={`min-w-0 truncate font-medium ${
                            active ? "text-gold" : g.id == null ? "text-dim" : "text-fg"
                          }`}
                        >
                          {g.name}
                        </span>
                        <span className="shrink-0 text-gain tabular-nums">
                          {formatNumber(g.online)} en línea
                        </span>
                      </span>
                      <span aria-hidden="true" className="mt-1.5 block h-1 rounded-full bg-raised">
                        <span
                          className="block h-full rounded-full bg-gain"
                          style={{ width: `${Math.max((g.online / maxGuildOnline) * 100, 4)}%` }}
                        />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </article>
      </section>

      {/* Daily ranking */}
      <section aria-labelledby="online-ranking" className="mt-10 sm:mt-12">
        <div ref={listTop} className="scroll-mt-4">
          <h3 id="online-ranking" className="font-display text-xl font-semibold">
            Ranking de horas jugadas hoy
          </h3>
          <p className="mt-1 text-sm text-dim" role="status">
            {sorted.length === report.players.length
              ? `${formatNumber(report.players.length)} jugadores con tiempo de juego hoy · ${formatNumber(summary.onlineNow)} en línea`
              : `Mostrando ${formatNumber(sorted.length)} de ${formatNumber(report.players.length)} jugadores`}
          </p>
        </div>

        <div className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-center">
          <div
            role="group"
            aria-label="Qué jugadores mostrar"
            className="inline-flex self-start rounded-md border border-line bg-panel p-1"
          >
            {(
              [
                ["all", `Todos los de hoy (${formatNumber(summary.playedToday)})`],
                ["online", `En línea ahora (${formatNumber(summary.onlineNow)})`],
              ] as const
            ).map(([key, label]) => {
              const active = view === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setView(key);
                    setPage(1);
                  }}
                  className={`inline-flex min-h-9 items-center gap-1.5 rounded px-3 text-sm font-medium whitespace-nowrap transition-colors ${
                    active ? "bg-gold font-display font-semibold text-ink" : "text-dim hover:text-fg"
                  }`}
                >
                  {key === "online" && !active && summary.onlineNow > 0 && <LiveDot size="sm" />}
                  {label}
                </button>
              );
            })}
          </div>

          <div className="grid flex-1 gap-3 sm:grid-cols-[minmax(0,1fr)_13rem_13rem]">
            <div>
              <label htmlFor="online-search" className="sr-only">
                Buscar jugador o gremio
              </label>
              <input
                id="online-search"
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
                <label htmlFor="online-guild" className="sr-only">
                  Filtrar por gremio
                </label>
                <select
                  id="online-guild"
                  value={guildFilter}
                  onChange={(e) => {
                    setGuildFilter(e.target.value);
                    setPage(1);
                  }}
                  className={controlClass}
                >
                  <option value="all">Gremio: todos</option>
                  {report.guilds.map((g) => (
                    <option key={g.id ?? "none"} value={g.id == null ? "none" : String(g.id)}>
                      {g.name} ({g.online} en línea)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="online-sort" className="sr-only">
                  Ordenar por
                </label>
                <select
                  id="online-sort"
                  value={sort}
                  onChange={(e) => {
                    setSort(e.target.value as SortKey);
                    setPage(1);
                  }}
                  className={controlClass}
                >
                  <option value="today">Orden: horas hoy</option>
                  <option value="session">Orden: sesión actual</option>
                  <option value="exp">Orden: EXP hoy</option>
                  <option value="level">Orden: nivel</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        {sorted.length === 0 ? (
          <div className="mt-4 rounded-lg border border-dashed border-line px-5 py-10 text-center">
            <p className="font-medium">
              {report.players.length === 0
                ? "Todavía no hay tiempo de juego registrado hoy"
                : view === "online" && summary.onlineNow === 0
                  ? "No hay nadie en línea en este momento"
                  : "Ningún jugador coincide con los filtros"}
            </p>
            <p className="mx-auto mt-1 max-w-md text-sm text-pretty text-dim">
              {report.players.length === 0
                ? "La lista se llena con cada lectura de 5 minutos a partir de las 00:00 o desde que empezó el registro."
                : "Prueba a quitar los filtros o vuelve a mirar en unos minutos."}
            </p>
            {filtersActive && (
              <button
                type="button"
                onClick={clearFilters}
                className="mt-4 h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised"
              >
                Quitar filtros
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Wide screens */}
            <table className="mt-4 hidden w-full border-collapse md:table">
              <caption className="sr-only">
                Jugadores ordenados por horas jugadas hoy, con su estado de conexión
              </caption>
              <thead>
                <tr className="text-sm text-dim">
                  <th scope="col" className={`${thBase} pl-2 text-left`}>
                    #
                  </th>
                  <th scope="col" className={`${thBase} w-full text-left`}>
                    Jugador
                  </th>
                  <th scope="col" className={`${thBase} text-left`}>
                    Estado
                  </th>
                  <th scope="col" className={`${thBase} text-right`}>
                    Horas hoy
                  </th>
                  <th scope="col" className={`${thBase} text-right`}>
                    EXP hoy
                  </th>
                  <th scope="col" className={`${thBase} hidden pr-2 text-right lg:table-cell`}>
                    EXP/h
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((p, i) => {
                  const pos = (currentPage - 1) * PAGE_SIZE + i + 1;
                  const fromBoard = boardById.get(p.id);
                  return (
                    <tr
                      key={p.id}
                      onClick={() => openPlayer(p)}
                      className="cursor-pointer border-b border-line/60 transition-colors hover:bg-panel"
                    >
                      <td
                        className={`py-3 pr-3 pl-2 font-display font-semibold tabular-nums ${
                          pos <= 3 ? "text-gold" : "text-dim"
                        }`}
                      >
                        {pos}
                      </td>
                      <td className="w-full max-w-0 px-3 py-3">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openPlayer(p);
                          }}
                          className="block max-w-full truncate rounded-sm text-left font-medium underline-offset-4 hover:underline"
                        >
                          {p.name}
                        </button>
                        <span className="mt-0.5 block truncate text-sm text-dim">
                          {classLabel(p.classId)} · Nv. {formatNumber(p.level)}
                          {p.guildName && <span className="text-fg/80"> · {p.guildName}</span>}
                          {p.schedule && (
                            <span className="text-gold/85">
                              {` · ${p.schedule.range} (${p.schedule.period})`}
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-sm whitespace-nowrap">
                        {p.online ? (
                          <>
                            <span className="inline-flex items-center gap-1.5 font-medium text-gain">
                              <LiveDot size="sm" />
                              En línea
                            </span>
                            <span className="block text-xs text-dim tabular-nums">
                              {p.sessionSeconds && p.sessionSeconds >= 60 && p.sessionStart
                                ? `desde las ${formatClock(p.sessionStart)} · ${formatDuration(p.sessionSeconds)}`
                                : "recién conectado"}
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="text-dim">Desconectado</span>
                            <span className="block text-xs text-dim">
                              visto {relativeTime(p.lastSeenAt, now)}
                            </span>
                          </>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right whitespace-nowrap">
                        <span
                          className={`font-display font-semibold tabular-nums ${
                            p.secondsToday > 0 ? "text-fg" : "text-dim"
                          }`}
                        >
                          {formatDuration(p.secondsToday)}
                        </span>
                        <span
                          aria-hidden="true"
                          className="mt-1 ml-auto block h-1 w-28 overflow-hidden rounded-full bg-raised"
                        >
                          <span
                            className={`block h-full rounded-full ${p.online ? "bg-gain" : "bg-dim/60"}`}
                            style={{
                              width: `${p.secondsToday > 0 ? Math.max((p.secondsToday / maxSeconds) * 100, 3) : 0}%`,
                            }}
                          />
                        </span>
                      </td>
                      <td
                        className={`px-3 py-3 text-right font-medium whitespace-nowrap tabular-nums ${
                          fromBoard ? gainTone(fromBoard.day) : "text-dim"
                        }`}
                      >
                        {fromBoard ? formatGain(fromBoard.day) : "—"}
                      </td>
                      <td
                        className={`hidden py-3 pr-2 pl-3 text-right whitespace-nowrap tabular-nums lg:table-cell ${
                          fromBoard ? gainTone(fromBoard.perHour) : "text-dim"
                        }`}
                      >
                        {fromBoard ? formatGain(fromBoard.perHour) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Small screens */}
            <ul className="mt-4 divide-y divide-line/60 border-y border-line/60 md:hidden">
              {visible.map((p, i) => {
                const pos = (currentPage - 1) * PAGE_SIZE + i + 1;
                const fromBoard = boardById.get(p.id);
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => openPlayer(p)}
                      className="-mx-2 block w-[calc(100%+1rem)] rounded-md px-2 py-3.5 text-left transition-colors active:bg-panel"
                    >
                      <span className="flex items-baseline gap-3">
                        <span
                          className={`w-8 shrink-0 font-display font-semibold tabular-nums ${
                            pos <= 3 ? "text-gold" : "text-dim"
                          }`}
                        >
                          {pos}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate font-medium">{p.name}</span>
                            {p.online && <LiveDot size="sm" />}
                          </span>
                          <span className="block truncate text-sm text-dim">
                            {classLabel(p.classId)} · Nv. {formatNumber(p.level)}
                            {p.guildName && ` · ${p.guildName}`}
                          </span>
                          {p.schedule && (
                            <span className="block text-xs text-gold/90">
                              Horario: {p.schedule.range} ({p.schedule.period})
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block text-xs text-dim">Hoy</span>
                          <span className="block font-display font-semibold tabular-nums">
                            {formatDuration(p.secondsToday)}
                          </span>
                        </span>
                      </span>
                      <span className="mt-1.5 block pl-11 text-xs">
                        {p.online ? (
                          <span className="text-gain">
                            En línea
                            {p.sessionSeconds && p.sessionSeconds >= 60
                              ? ` · sesión ${formatDuration(p.sessionSeconds)}`
                              : " · recién conectado"}
                          </span>
                        ) : (
                          <span className="text-dim">
                            Desconectado · visto {relativeTime(p.lastSeenAt, now)}
                          </span>
                        )}
                        {fromBoard && fromBoard.day !== 0 && (
                          <span className={gainTone(fromBoard.day)}>
                            {" "}
                            · EXP hoy {formatGain(fromBoard.day, true)}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>

            {pageCount > 1 && (
              <nav
                aria-label="Paginación de jugadores"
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

        <p className="mt-6 text-sm text-pretty text-dim">
          Cómo se mide: en cada lectura, los jugadores con «visto hace» de{" "}
          <strong className="font-medium text-fg">
            {Math.round(report.config.onlineLagSeconds / 60)} minutos o menos
          </strong>{" "}
          cuentan como <span className="text-gain">en línea</span>, y los que superan los{" "}
          <strong className="font-medium text-fg">
            {Math.round(report.config.onlineLagSeconds / 60)} minutos
          </strong>{" "}
          se marcan como desconectados. Las horas jugadas suman los tramos entre actualizaciones
          seguidas y una desconexión detectada corta la sesión. Incluye a los 1.000 jugadores del
          ranking de experiencia del servidor.
        </p>
      </section>
    </div>
  );
}
