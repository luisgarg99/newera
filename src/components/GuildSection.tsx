"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GuildActivityMonitor } from "@/components/GuildActivityMonitor";
import {
  className as classLabel,
  formatCalendarShort,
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
  GuildDirectoryItem,
  GuildDirectoryResponse,
  GuildHourBucket,
  GuildMemberRow,
  GuildReport,
} from "@/lib/guilds";
import type { PlayerRow } from "@/lib/stats";

const DEFAULT_GUILD_ID = 213; // NEW ERA
const STORAGE_KEY = "grindhero:selectedGuildId";
const POLL_MS = 30_000;
const HOUR_MS = 3_600_000;

type GuildSortKey = "day" | "perHour" | "week" | "month" | "level" | "exp";
type Sort = { key: GuildSortKey; dir: "asc" | "desc" };
type MemberFilter =
  | "all"
  | "active"
  | "dayGainers"
  | "leveledToday"
  | "leadership"
  | "inactive7d"
  | "unranked";

type ReportState =
  | { guildId: number; status: "loading" }
  | { guildId: number; status: "error"; message: string }
  | { guildId: number; status: "ready"; report: GuildReport };

type Notice = { tone: "ok" | "warn"; text: string };

const controlClass =
  "h-11 w-full rounded-md border border-line bg-panel px-3 text-base text-fg placeholder:text-dim/80 transition-colors hover:border-dim/60";

const thBase =
  "sticky top-0 z-10 border-b border-line bg-ink px-3 py-3 font-medium whitespace-nowrap";

const pctFormat = new Intl.NumberFormat("es-ES", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 1,
});

type Props = {
  timeZone: string;
  now: number;
  initialGuildId: number | null;
  onGuildChange?: (guildId: number) => void;
  onSelectPlayer: (player: PlayerRow) => void;
};

function toPlayerRow(m: GuildMemberRow): PlayerRow {
  return {
    id: m.id,
    rank: m.rank ?? 0,
    name: m.name,
    classId: m.classId ?? 0,
    level: m.level,
    exp: m.exp ?? 0,
    lastSeenAt: m.lastSeenAt,
    perHour: m.perHour ?? 0,
    active: m.active,
    day: m.day ?? 0,
    week: m.week ?? 0,
    month: m.month ?? 0,
    trackedSince: m.trackedSince,
    schedule: m.schedule,
  };
}

function readInitialGuildId(fromProp: number | null): number {
  if (fromProp && Number.isInteger(fromProp) && fromProp > 0) return fromProp;
  if (typeof window !== "undefined") {
    try {
      const saved = Number(window.localStorage.getItem(STORAGE_KEY));
      if (Number.isInteger(saved) && saved > 0) return saved;
    } catch {
      // Ignore storage access errors in private browsing.
    }
  }
  return DEFAULT_GUILD_ID;
}

export function GuildSection({
  timeZone,
  now,
  initialGuildId,
  onGuildChange,
  onSelectPlayer,
}: Props) {
  const [subview, setSubview] = useState<"roster" | "radar">("roster");
  const [radarFilterGuildId, setRadarFilterGuildId] = useState<number | null>(null);

  const [directory, setDirectory] = useState<GuildDirectoryItem[] | null>(null);
  const [dirError, setDirError] = useState(false);
  const [guildId, setGuildId] = useState<number>(() => readInitialGuildId(initialGuildId));
  const [reportState, setReportState] = useState<ReportState | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [guildSearch, setGuildSearch] = useState("");
  const pickerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [memberQuery, setMemberQuery] = useState("");
  const [memberFilter, setMemberFilter] = useState<MemberFilter>("all");
  const [classFilter, setClassFilter] = useState<number | null>(null);
  const [sort, setSort] = useState<Sort>({ key: "day", dir: "desc" });

  const [refreshingRoster, setRefreshingRoster] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const tableTopRef = useRef<HTMLDivElement>(null);

  const selectGuild = useCallback(
    (nextId: number) => {
      setGuildId(nextId);
      setPickerOpen(false);
      setGuildSearch("");
      setMemberQuery("");
      setMemberFilter("all");
      setClassFilter(null);
      setNotice(null);
      try {
        window.localStorage.setItem(STORAGE_KEY, String(nextId));
      } catch {
        // Ignore storage errors.
      }
      onGuildChange?.(nextId);
    },
    [onGuildChange],
  );

  // Load the directory of Endora (PvP) guilds.
  const loadDirectory = useCallback(async () => {
    try {
      const res = await fetch("/api/guilds", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as GuildDirectoryResponse;
      setDirectory(body.guilds);
      setDirError(false);
    } catch {
      setDirError(true);
    }
  }, []);

  useEffect(() => {
    const initMode = setTimeout(() => {
      const params = new URLSearchParams(window.location.search);
      if (params.get("modo") === "radar") {
        setSubview("radar");
      }
    }, 0);
    return () => clearTimeout(initMode);
  }, []);

  const switchSubview = useCallback(
    (next: "roster" | "radar", filterGid: number | null = null) => {
      setRadarFilterGuildId(filterGid);
      setSubview(next);
      if (typeof window === "undefined") return;
      const url = new URL(window.location.href);
      url.searchParams.set("vista", "gremios");
      if (next === "radar") {
        url.searchParams.set("modo", "radar");
      } else {
        url.searchParams.delete("modo");
      }
      window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    },
    [],
  );

  useEffect(() => {
    const first = setTimeout(() => void loadDirectory(), 0);
    return () => clearTimeout(first);
  }, [loadDirectory]);

  // Load and poll the selected guild's report.
  useEffect(() => {
    const controller = new AbortController();

    const fetchReport = () => {
      fetch(`/api/guilds/${guildId}?tz=${encodeURIComponent(timeZone)}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (res) => {
          const body = await res.json().catch(() => null);
          if (!res.ok || !body) {
            throw new Error(body?.error ?? "No se pudo cargar el gremio.");
          }
          setReportState({
            guildId,
            status: "ready",
            report: body as GuildReport,
          });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          setReportState((prev) => {
            // Keep stale data on screen during background polls if we already have this guild.
            if (prev && prev.guildId === guildId && prev.status === "ready") return prev;
            return {
              guildId,
              status: "error",
              message: err instanceof Error ? err.message : "No se pudo cargar el gremio.",
            };
          });
        });
    };

    const initial = setTimeout(fetchReport, 0);
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") fetchReport();
    }, POLL_MS);

    return () => {
      controller.abort();
      clearTimeout(initial);
      clearInterval(poll);
    };
  }, [guildId, timeZone, reloadToken]);

  // Close the guild picker on outside click or Escape, and focus search when opened.
  useEffect(() => {
    if (!pickerOpen) return;
    const focusTimer = setTimeout(() => searchInputRef.current?.focus(), 10);

    const onPointerDown = (event: MouseEvent) => {
      if (!pickerRef.current?.contains(event.target as Node)) {
        setPickerOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPickerOpen(false);
    };

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [pickerOpen]);

  const refreshRoster = async () => {
    setRefreshingRoster(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/guilds/${guildId}`, { method: "POST" });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body) {
        throw new Error(body?.error ?? "No se pudo actualizar la plantilla.");
      }
      if (body.status === "skipped") {
        setNotice({
          tone: "ok",
          text: `La plantilla ya está reciente. Podrás volver a consultarla a las ${formatClock(body.nextAllowedAt)}.`,
        });
      } else {
        setNotice({
          tone: "ok",
          text: `Plantilla actualizada: ${formatNumber(body.memberCount)} miembros sincronizados.`,
        });
        void loadDirectory();
        setReloadToken((n) => n + 1);
      }
    } catch (err) {
      setNotice({
        tone: "warn",
        text: err instanceof Error ? err.message : "No se pudo actualizar la plantilla.",
      });
    } finally {
      setRefreshingRoster(false);
    }
  };

  const filteredGuilds = useMemo(() => {
    if (!directory) return [];
    const needle = normalize(guildSearch);
    if (!needle) return directory;
    return directory.filter(
      (g) =>
        normalize(g.name).includes(needle) ||
        (g.leaderName ? normalize(g.leaderName).includes(needle) : false),
    );
  }, [directory, guildSearch]);

  const currentState =
    reportState && reportState.guildId === guildId
      ? reportState
      : { guildId, status: "loading" as const };

  const report = currentState.status === "ready" ? currentState.report : null;
  const activeDirEntry = directory?.find((g) => g.id === guildId) ?? null;

  // Which gain metric drives the "Aporte" (% share) column & level-up badge.
  const shareMetric: "perHour" | "day" | "week" | "month" =
    sort.key === "perHour" || sort.key === "week" || sort.key === "month"
      ? sort.key
      : "day";

  const shareLabel: Record<typeof shareMetric, string> = {
    perHour: "EXP/h",
    day: "hoy",
    week: "semana",
    month: "mes",
  };

  const positivePool = useMemo(() => {
    if (!report) return 0;
    return report.members.reduce((sum, m) => {
      const val = m[shareMetric] ?? 0;
      return val > 0 ? sum + val : sum;
    }, 0);
  }, [report, shareMetric]);

  const sortedMembers = useMemo(() => {
    if (!report) return [];
    const needle = normalize(memberQuery);
    const WEEK_MS = 7 * 24 * 3_600_000;

    const filtered = report.members.filter((m) => {
      if (needle && !normalize(m.name).includes(needle)) return false;
      if (classFilter != null && m.classId !== classFilter) return false;

      switch (memberFilter) {
        case "active":
          return m.active;
        case "dayGainers":
          return (m.day ?? 0) > 0;
        case "leveledToday":
          return (m.dayLevels ?? 0) > 0;
        case "leadership":
          return m.role >= 1;
        case "inactive7d":
          return Boolean(m.lastSeenAt && now - Date.parse(m.lastSeenAt) > WEEK_MS);
        case "unranked":
          return !m.inRanking;
        default:
          return true;
      }
    });

    const direction = sort.dir === "asc" ? 1 : -1;
    const metricValue = (m: GuildMemberRow): number => {
      if (sort.key === "level") return m.level;
      const v = m[sort.key];
      return v ?? Number.NEGATIVE_INFINITY;
    };

    return filtered.sort((a, b) => {
      // Always keep unranked members below tracked ones when sorting by EXP metrics.
      if (sort.key !== "level" && a.inRanking !== b.inRanking) {
        return a.inRanking ? -1 : 1;
      }
      const diff = (metricValue(a) - metricValue(b)) * direction;
      if (diff !== 0 && Number.isFinite(diff)) return diff;
      return (
        (b.day ?? -1) - (a.day ?? -1) ||
        (b.perHour ?? -1) - (a.perHour ?? -1) ||
        b.level - a.level ||
        a.id - b.id
      );
    });
  }, [report, memberQuery, memberFilter, classFilter, sort, now]);

  const changeSort = (key: GuildSortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { key, dir: "desc" },
    );
  };

  const jumpToFilter = (next: MemberFilter) => {
    setMemberFilter((prev) => (prev === next ? "all" : next));
    tableTopRef.current?.scrollIntoView({ block: "start" });
  };

  const clearMemberFilters = () => {
    setMemberQuery("");
    setMemberFilter("all");
    setClassFilter(null);
  };

  const levelGainFor = (m: GuildMemberRow): number => {
    if (!m.inRanking) return 0;
    if (shareMetric === "week") return m.weekLevels ?? 0;
    if (shareMetric === "month") return m.monthLevels ?? 0;
    return m.dayLevels ?? 0;
  };

  const sharePctFor = (m: GuildMemberRow): number | null => {
    if (!m.inRanking || positivePool <= 0) return null;
    const v = m[shareMetric] ?? 0;
    if (v <= 0) return 0;
    return Math.min(100, (v / positivePool) * 100);
  };

  return (
    <div>
      {/* Sub-navigation between Single Guild Ranking & Server-wide Join/Leave Radar */}
      <div
        role="group"
        aria-label="Modo del apartado de gremios"
        className="mb-6 grid grid-cols-1 gap-2 sm:inline-flex sm:rounded-lg sm:border sm:border-line sm:bg-panel sm:p-1"
      >
        <button
          type="button"
          id="guild-mode-roster"
          aria-pressed={subview === "roster"}
          onClick={() => switchSubview("roster")}
          className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-md border px-4 py-2 font-display text-sm font-semibold transition-colors sm:border-0 ${
            subview === "roster"
              ? "border-gold bg-gold text-ink"
              : "border-line bg-panel text-dim hover:bg-raised hover:text-fg sm:bg-transparent"
          }`}
        >
          Plantilla y ranking interno
        </button>
        <button
          type="button"
          id="guild-mode-radar"
          aria-pressed={subview === "radar"}
          onClick={() => switchSubview("radar", null)}
          className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-md border px-4 py-2 font-display text-sm font-semibold transition-colors sm:border-0 ${
            subview === "radar"
              ? "border-gold bg-gold text-ink"
              : "border-line bg-panel text-dim hover:bg-raised hover:text-fg sm:bg-transparent"
          }`}
        >
          Monitor de entradas y salidas
          <span
            className={`rounded px-1.5 py-0.5 font-sans text-xs font-medium ${
              subview === "radar"
                ? "bg-ink/20 text-ink"
                : "bg-gold/15 text-gold"
            }`}
          >
            Radar
          </span>
        </button>
      </div>

      {subview === "radar" ? (
        <GuildActivityMonitor
          key={radarFilterGuildId ?? "all"}
          timeZone={timeZone}
          now={now}
          directory={directory}
          initialFilterGuildId={radarFilterGuildId}
          onInspectGuild={(gid) => {
            selectGuild(gid);
            switchSubview("roster");
          }}
          onSelectPlayer={onSelectPlayer}
        />
      ) : (
        <>
      {/* Guild selector & identity card */}
      <section
        aria-labelledby="guild-picker-heading"
        className="rounded-lg border border-line bg-panel p-5 sm:p-6"
      >
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1">
            <p
              id="guild-picker-heading"
              className="font-display text-xs font-semibold tracking-[0.14em] text-gold uppercase"
            >
              Gremio seleccionado · Endora (PvP)
            </p>

            <div ref={pickerRef} className="relative mt-2 max-w-xl">
              <button
                type="button"
                id="guild-picker-button"
                aria-haspopup="listbox"
                aria-expanded={pickerOpen}
                onClick={() => setPickerOpen((o) => !o)}
                className="flex min-h-12 w-full items-center justify-between gap-3 rounded-md border border-line bg-ink px-4 py-2.5 text-left transition-colors hover:border-gold/60"
              >
                <span className="min-w-0">
                  <span className="block truncate font-display text-xl font-bold text-fg sm:text-2xl">
                    {report?.guild.name ?? activeDirEntry?.name ?? `Gremio #${guildId}`}
                  </span>
                  <span className="mt-0.5 block text-sm text-dim">
                    {report
                      ? `${formatNumber(report.guild.memberCount)} miembros · ${
                          report.guild.leaderName
                            ? `Líder: ${report.guild.leaderName}`
                            : report.guild.server
                        }`
                      : activeDirEntry
                        ? `${formatNumber(activeDirEntry.memberCount)} miembros · ${
                            activeDirEntry.leaderName
                              ? `Líder: ${activeDirEntry.leaderName}`
                              : activeDirEntry.server
                          }`
                        : "Cargando información del gremio…"}
                  </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-raised px-3 py-1.5 text-sm font-medium text-gold">
                  Cambiar
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    className={`size-4 transition-transform ${pickerOpen ? "rotate-180" : ""}`}
                  >
                    <path
                      fillRule="evenodd"
                      d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.168l3.71-3.938a.75.75 0 1 1 1.08 1.04l-4.25 4.5a.75.75 0 0 1-1.08 0l-4.25-4.5a.75.75 0 0 1 .02-1.06Z"
                      clipRule="evenodd"
                    />
                  </svg>
                </span>
              </button>

              {pickerOpen && (
                <div className="absolute right-0 left-0 z-30 mt-2 rounded-lg border border-line bg-panel p-3 shadow-2xl">
                  <label htmlFor="guild-directory-search" className="sr-only">
                    Buscar gremio por nombre o líder
                  </label>
                  <input
                    ref={searchInputRef}
                    id="guild-directory-search"
                    type="search"
                    value={guildSearch}
                    onChange={(e) => setGuildSearch(e.target.value)}
                    placeholder={
                      directory
                        ? `Buscar entre ${formatNumber(directory.length)} gremios o líder…`
                        : "Buscar gremio…"
                    }
                    autoComplete="off"
                    spellCheck={false}
                    className={controlClass}
                  />

                  {!directory && !dirError && (
                    <p className="px-2 py-4 text-sm text-dim">
                      Cargando gremios de Endora (PvP)…
                    </p>
                  )}

                  {dirError && !directory && (
                    <div className="p-3 text-sm">
                      <p className="text-loss">No se pudo cargar el listado de gremios.</p>
                      <button
                        type="button"
                        onClick={() => void loadDirectory()}
                        className="mt-2 h-11 rounded-md border border-line px-4 font-medium hover:bg-raised"
                      >
                        Reintentar
                      </button>
                    </div>
                  )}

                  {directory && (
                    <ul
                      role="listbox"
                      aria-label="Gremios de Endora (PvP)"
                      className="mt-2 max-h-72 divide-y divide-line/50 overflow-y-auto"
                    >
                      {filteredGuilds.length === 0 ? (
                        <li className="px-2 py-4 text-center text-sm text-dim">
                          Ningún gremio coincide con «{guildSearch}».
                        </li>
                      ) : (
                        filteredGuilds.map((g) => {
                          const selected = g.id === guildId;
                          return (
                            <li key={g.id} role="option" aria-selected={selected}>
                              <button
                                type="button"
                                onClick={() => selectGuild(g.id)}
                                className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors ${
                                  selected
                                    ? "bg-gold/15 text-gold"
                                    : "text-fg hover:bg-raised"
                                }`}
                              >
                                <span className="min-w-0">
                                  <span className="block truncate font-medium">
                                    {g.name}
                                    {g.id === DEFAULT_GUILD_ID && (
                                      <span className="ml-2 rounded bg-gold/20 px-1.5 py-0.5 font-display text-xs font-semibold text-gold">
                                        Destacado
                                      </span>
                                    )}
                                  </span>
                                  {g.leaderName && (
                                    <span className="block truncate text-xs text-dim">
                                      Líder: {g.leaderName}
                                    </span>
                                  )}
                                </span>
                                <span className="shrink-0 text-sm text-dim tabular-nums">
                                  {formatNumber(g.memberCount)}{" "}
                                  {g.memberCount === 1 ? "miembro" : "miembros"}
                                </span>
                              </button>
                            </li>
                          );
                        })
                      )}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {guildId !== DEFAULT_GUILD_ID && (
              <p className="mt-2.5 text-sm text-dim">
                Acceso rápido:{" "}
                <button
                  type="button"
                  onClick={() => selectGuild(DEFAULT_GUILD_ID)}
                  className="font-medium text-gold underline decoration-gold/40 underline-offset-4 hover:decoration-gold"
                >
                  volver a NEW ERA
                </button>
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 lg:flex-col lg:items-end lg:gap-2">
            {report?.guild.membersSyncedAt && (
              <p className="w-full text-sm text-dim lg:w-auto lg:text-right">
                Plantilla leída {relativeTime(report.guild.membersSyncedAt, now)} ·{" "}
                {formatNumber(report.guild.trackedCount)} de{" "}
                {formatNumber(report.guild.memberCount)} en el ranking
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={refreshRoster}
                disabled={refreshingRoster || currentState.status === "loading"}
                className="inline-flex h-11 items-center gap-2 rounded-md border border-line bg-ink px-4 text-sm font-medium text-fg transition-colors hover:bg-raised disabled:cursor-not-allowed disabled:opacity-50"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className={`size-4 ${refreshingRoster ? "motion-safe:animate-spin" : ""}`}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M20 11a8 8 0 1 0-2.3 5.7" />
                  <path d="M20 4v7h-7" />
                </svg>
                {refreshingRoster ? "Sincronizando…" : "Actualizar plantilla"}
              </button>
              <a
                href={`https://grindhero.online/es/guilds/${guildId}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-11 items-center rounded-md border border-line px-3.5 text-sm font-medium text-gold transition-colors hover:bg-raised"
              >
                Ficha oficial
                <span aria-hidden="true">&nbsp;↗</span>
                <span className="sr-only"> (se abre en una pestaña nueva)</span>
              </a>
            </div>
          </div>
        </div>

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

      {/* Loading skeleton while switching to an uncached guild */}
      {currentState.status === "loading" && (
        <div role="status" className="mt-6">
          <p className="text-sm text-dim">
            Consultando la plantilla y calculando la experiencia del gremio…
          </p>
          <div aria-hidden="true" className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-28 rounded-lg bg-panel motion-safe:animate-pulse" />
            ))}
          </div>
          <div aria-hidden="true" className="mt-6 grid gap-4 lg:grid-cols-2">
            <div className="h-56 rounded-lg bg-panel motion-safe:animate-pulse" />
            <div className="h-56 rounded-lg bg-panel motion-safe:animate-pulse" />
          </div>
        </div>
      )}

      {currentState.status === "error" && (
        <div
          role="alert"
          className="mt-6 rounded-lg border border-line bg-panel px-6 py-10 text-center"
        >
          <h3 className="font-display text-xl font-semibold">
            No se pudo cargar este gremio
          </h3>
          <p className="mx-auto mt-2 max-w-md text-pretty text-dim">
            {currentState.message}
          </p>
          <button
            type="button"
            onClick={() => {
              setReportState({ guildId, status: "loading" });
              setReloadToken((n) => n + 1);
            }}
            className="mt-5 h-11 rounded-md bg-gold px-5 font-display font-semibold text-ink transition-colors hover:bg-[#f3c466]"
          >
            Reintentar
          </button>
        </div>
      )}

      {report && (
        <>
          {/* 4 collective KPI cards */}
          <section aria-labelledby="guild-kpis-heading" className="mt-6">
            <h2 id="guild-kpis-heading" className="sr-only">
              Experiencia generada por el gremio
            </h2>
            <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-line bg-panel p-5">
                <dt className="text-sm text-dim">EXP/h del gremio (5 min)</dt>
                <dd
                  className={`mt-1.5 font-display text-2xl font-bold tabular-nums ${gainTone(report.summary.perHour)}`}
                >
                  {formatGain(report.summary.perHour)}
                  <span className="font-sans text-sm font-normal text-dim">/h</span>
                </dd>
                <p className="mt-2 text-sm text-dim">
                  {report.summary.activeNow === 0 ? (
                    "Ningún miembro subiendo ahora"
                  ) : (
                    <button
                      type="button"
                      onClick={() => jumpToFilter("active")}
                      className="text-left text-gain underline decoration-gain/40 underline-offset-4 hover:decoration-gain"
                    >
                      {report.summary.activeNow === 1
                        ? "1 miembro subiendo ahora"
                        : `${formatNumber(report.summary.activeNow)} miembros subiendo ahora`}
                    </button>
                  )}
                </p>
              </div>

              {(
                [
                  ["Experiencia hoy", report.summary.day],
                  ["Esta semana", report.summary.week],
                  ["Este mes", report.summary.month],
                ] as const
              ).map(([title, stat]) => (
                <div key={title} className="rounded-lg border border-line bg-panel p-5">
                  <dt className="text-sm text-dim">{title}</dt>
                  <dd
                    className={`mt-1.5 font-display text-2xl font-bold tabular-nums ${gainTone(stat.exp)}`}
                  >
                    {formatGain(stat.exp)}
                  </dd>
                  <p className="mt-2 text-sm text-dim">
                    {stat.gainers === 1
                      ? "1 miembro sumó"
                      : `${formatNumber(stat.gainers)} miembros sumaron`}
                    {stat.levels !== 0 && (
                      <span
                        className={`ml-1.5 font-medium whitespace-nowrap ${gainTone(stat.levels)}`}
                      >
                        · {stat.levels > 0 ? `+${formatNumber(stat.levels)}` : formatNumber(stat.levels)}{" "}
                        {Math.abs(stat.levels) === 1 ? "nivel" : "niveles"}
                      </span>
                    )}
                  </p>
                </div>
              ))}
            </dl>
          </section>

          {/* Progress & Roster Health row */}
          <section
            aria-labelledby="guild-progress-heading"
            className="mt-6 grid gap-4 lg:grid-cols-2"
          >
            <h2 id="guild-progress-heading" className="sr-only">
              Métricas de progreso y salud de la plantilla
            </h2>

            {/* Hourly collective chart */}
            <article className="flex flex-col rounded-lg border border-line bg-panel p-5">
              <header className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-display text-lg font-semibold">
                  Ritmo colectivo por hora
                </h3>
                <p className="text-sm text-dim">Últimas 24 horas</p>
              </header>
              <GuildHoursChart
                hours={report.hours}
                dayExp={report.summary.day.exp}
                dayGainers={report.summary.day.gainers}
              />
            </article>

            {/* Roster progress, levels, connection activity & class composition */}
            <article className="flex flex-col justify-between rounded-lg border border-line bg-panel p-5">
              <div>
                <header className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-display text-lg font-semibold">
                    Progreso y estado de la plantilla
                  </h3>
                  <p className="text-sm text-dim">
                    Nivel medio:{" "}
                    <span className="font-semibold text-fg tabular-nums">
                      {formatNumber(report.summary.avgLevel)}
                    </span>
                  </p>
                </header>

                <dl className="mt-4 grid grid-cols-2 gap-3 rounded-md border border-line bg-ink/60 p-3.5 text-sm sm:grid-cols-3">
                  <div className="min-w-0">
                    <dt className="text-xs text-dim">Mayor nivel</dt>
                    <dd className="mt-0.5 truncate font-medium text-fg tabular-nums">
                      Nv. {formatNumber(report.summary.maxLevel)}
                      {report.summary.topMemberName && (
                        <span className="block truncate text-xs text-dim">
                          {report.summary.topMemberName}
                        </span>
                      )}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-xs text-dim">Exp. acumulada</dt>
                    <dd className="mt-0.5 font-medium text-fg tabular-nums">
                      {formatCompact(report.summary.totalExp)}
                      <span className="block text-xs text-dim">
                        en {formatNumber(report.guild.trackedCount)} rankeados
                      </span>
                    </dd>
                  </div>
                  <div className="col-span-2 min-w-0 sm:col-span-1">
                    <dt className="text-xs text-dim">Promedio activo hoy</dt>
                    <dd
                      className={`mt-0.5 font-medium tabular-nums ${gainTone(report.summary.day.exp)}`}
                    >
                      {report.summary.day.gainers > 0
                        ? formatGain(
                            Math.round(report.summary.day.exp / report.summary.day.gainers),
                            true,
                          )
                        : "0"}
                      <span className="block text-xs text-dim">por miembro que sumó</span>
                    </dd>
                  </div>
                </dl>

                {/* Activity bar */}
                {report.guild.memberCount > 0 && (
                  <div className="mt-4">
                    <div className="flex items-baseline justify-between text-xs text-dim">
                      <span>Actividad de conexión</span>
                      <span className="tabular-nums">
                        {formatNumber(report.summary.activity.seen24h)} en las últimas 24 h
                      </span>
                    </div>
                    <div
                      aria-hidden="true"
                      className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-raised"
                    >
                      {report.summary.activity.seen24h > 0 && (
                        <div
                          className="bg-gain"
                          style={{
                            width: `${(report.summary.activity.seen24h / report.guild.memberCount) * 100}%`,
                          }}
                        />
                      )}
                      {report.summary.activity.seen1to7d > 0 && (
                        <div
                          className="bg-gold"
                          style={{
                            width: `${(report.summary.activity.seen1to7d / report.guild.memberCount) * 100}%`,
                          }}
                        />
                      )}
                      {report.summary.activity.inactive7d > 0 && (
                        <div
                          className="bg-loss/80"
                          style={{
                            width: `${(report.summary.activity.inactive7d / report.guild.memberCount) * 100}%`,
                          }}
                        />
                      )}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-dim">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="size-2 rounded-full bg-gain" aria-hidden="true" />
                        24 h: {formatNumber(report.summary.activity.seen24h)}
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="size-2 rounded-full bg-gold" aria-hidden="true" />
                        1–7 d: {formatNumber(report.summary.activity.seen1to7d)}
                      </span>
                      {report.summary.activity.inactive7d > 0 ? (
                        <button
                          type="button"
                          onClick={() => jumpToFilter("inactive7d")}
                          className="inline-flex items-center gap-1.5 text-loss underline decoration-loss/40 underline-offset-4 hover:decoration-loss"
                        >
                          <span className="size-2 rounded-full bg-loss" aria-hidden="true" />
                          +7 d sin entrar: {formatNumber(report.summary.activity.inactive7d)}
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1.5">
                          <span className="size-2 rounded-full bg-loss/80" aria-hidden="true" />
                          +7 d: 0
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Class composition pills */}
              {report.summary.classes.length > 0 && (
                <div className="mt-4 border-t border-line/70 pt-3.5">
                  <p className="text-xs text-dim">
                    Composición por clase (pulsa para filtrar):
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {report.summary.classes.slice(0, 8).map((c) => {
                      const active = classFilter === c.classId;
                      return (
                        <button
                          key={c.classId}
                          type="button"
                          onClick={() =>
                            setClassFilter((prev) => (prev === c.classId ? null : c.classId))
                          }
                          className={`min-h-8 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors tabular-nums ${
                            active
                              ? "border-gold bg-gold/15 text-gold"
                              : "border-line bg-ink/50 text-fg hover:bg-raised"
                          }`}
                        >
                          {classLabel(c.classId)} · {c.count}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </article>
          </section>

          {/* Recent Roster Movements in this Guild + Jump to Server Radar */}
          <section
            aria-labelledby="guild-recent-moves-heading"
            className="mt-6 rounded-lg border border-line bg-panel p-5"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3
                  id="guild-recent-moves-heading"
                  className="font-display text-lg font-semibold"
                >
                  Altas, bajas y cambios de bando en {report.guild.name}
                </h3>
                <p className="text-sm text-dim">
                  Movimientos detectados en los últimos 14 días
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {report.recentMovements.length > 0 && (
                  <button
                    type="button"
                    onClick={() => switchSubview("radar", report.guild.id)}
                    className="min-h-10 rounded-md border border-line bg-ink px-3.5 text-xs font-medium text-fg transition-colors hover:bg-raised sm:text-sm"
                  >
                    Historial de {report.guild.name}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => switchSubview("radar", null)}
                  className="min-h-10 rounded-md border border-gold/40 bg-gold/10 px-3.5 text-xs font-semibold text-gold transition-colors hover:bg-gold/20 sm:text-sm"
                >
                  Analizar todos los gremios →
                </button>
              </div>
            </div>

            {report.recentMovements.length === 0 ? (
              <p className="mt-3 text-sm text-dim">
                Sin entradas ni salidas registradas en {report.guild.name} en los últimos 14
                días. Abre el monitor global para vigilar qué gremios rivales están reclutando.
              </p>
            ) : (
              <ul className="mt-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {report.recentMovements.map((mv) => {
                  const leavingThisGuild =
                    mv.type === "leave" ||
                    (mv.type === "transfer" && mv.fromGuildId === report.guild.id);
                  const badgeTone =
                    mv.type === "transfer"
                      ? "bg-gold/20 text-gold"
                      : leavingThisGuild
                        ? "bg-loss/20 text-loss"
                        : "bg-gain/20 text-gain";
                  const badgeText =
                    mv.type === "transfer"
                      ? "Cambio de bando"
                      : leavingThisGuild
                        ? "Salida"
                        : "Entrada";
                  const detail =
                    mv.type === "transfer"
                      ? mv.fromGuildId === report.guild.id
                        ? `Se fue a ${mv.toGuildName ?? "otro gremio"}`
                        : `Vino desde ${mv.fromGuildName ?? "otro gremio"}`
                      : leavingThisGuild
                        ? "Abandonó la plantilla"
                        : "Nuevo ingreso";

                  return (
                    <li
                      key={mv.id}
                      className="rounded-md border border-line bg-ink/60 px-3.5 py-2.5 text-sm"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 font-display text-xs font-semibold ${badgeTone}`}
                        >
                          {badgeText}
                        </span>
                        <span className="text-xs text-dim">
                          {relativeTime(mv.occurredAt, now)}
                        </span>
                      </div>
                      <p className="mt-1.5 truncate font-medium text-fg">
                        {mv.playerName}{" "}
                        <span className="font-normal text-dim tabular-nums">
                          · Nv. {formatNumber(mv.playerLevel)}
                        </span>
                      </p>
                      <p className="truncate text-xs text-dim">{detail}</p>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Internal Guild Ranking */}
          <section aria-labelledby="guild-ranking-heading" className="mt-10 sm:mt-12">
            <div ref={tableTopRef} className="scroll-mt-4">
              <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                <h2 id="guild-ranking-heading" className="font-display text-xl font-semibold">
                  Ranking interno de {report.guild.name}
                </h2>
                {report.tracking.since && (
                  <p className="text-sm text-dim">
                    Seguimiento desde el {formatDateTime(report.tracking.since)}
                  </p>
                )}
              </div>
              <p className="mt-1 text-sm text-dim" role="status">
                {sortedMembers.length === report.members.length
                  ? `${formatNumber(report.members.length)} miembros en la plantilla`
                  : `Mostrando ${formatNumber(sortedMembers.length)} de ${formatNumber(report.members.length)} miembros`}
                {classFilter != null && (
                  <>
                    {" · "}
                    <button
                      type="button"
                      onClick={() => setClassFilter(null)}
                      className="text-gold underline underline-offset-4"
                    >
                      Clase: {classLabel(classFilter)} (quitar)
                    </button>
                  </>
                )}
              </p>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_14rem_14rem]">
              <div>
                <label htmlFor="guild-member-search" className="sr-only">
                  Buscar miembro por nombre
                </label>
                <input
                  id="guild-member-search"
                  type="search"
                  value={memberQuery}
                  onChange={(e) => setMemberQuery(e.target.value)}
                  placeholder="Buscar miembro del gremio…"
                  autoComplete="off"
                  spellCheck={false}
                  className={controlClass}
                />
              </div>
              <div className="grid grid-cols-2 gap-3 sm:contents">
                <div>
                  <label htmlFor="guild-member-filter" className="sr-only">
                    Filtrar miembros
                  </label>
                  <select
                    id="guild-member-filter"
                    value={memberFilter}
                    onChange={(e) => setMemberFilter(e.target.value as MemberFilter)}
                    className={controlClass}
                  >
                    <option value="all">Ver: todos</option>
                    <option value="active">Subiendo ahora</option>
                    <option value="dayGainers">Sumaron hoy</option>
                    <option value="leveledToday">Subieron nivel</option>
                    <option value="leadership">Líder y capitanes</option>
                    <option value="inactive7d">Inactivos (+7 d)</option>
                    {report.guild.memberCount > report.guild.trackedCount && (
                      <option value="unranked">Fuera del ranking</option>
                    )}
                  </select>
                </div>
                <div>
                  <label htmlFor="guild-sort-by" className="sr-only">
                    Ordenar ranking interno por
                  </label>
                  <select
                    id="guild-sort-by"
                    value={sort.key}
                    onChange={(e) =>
                      setSort({ key: e.target.value as GuildSortKey, dir: "desc" })
                    }
                    className={controlClass}
                  >
                    <option value="day">Orden: exp. hoy</option>
                    <option value="perHour">Orden: EXP/h</option>
                    <option value="week">Orden: exp. semana</option>
                    <option value="month">Orden: exp. mes</option>
                    <option value="level">Orden: nivel</option>
                    <option value="exp">Orden: exp. total</option>
                  </select>
                </div>
              </div>
            </div>

            {sortedMembers.length === 0 ? (
              <div className="mt-4 rounded-lg border border-dashed border-line px-5 py-10 text-center">
                <p className="font-medium">Ningún miembro coincide con los filtros activos</p>
                <button
                  type="button"
                  onClick={clearMemberFilters}
                  className="mt-4 h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised"
                >
                  Mostrar todos los miembros
                </button>
              </div>
            ) : (
              <>
                {/* Desktop internal ranking table */}
                <table className="mt-4 hidden w-full border-collapse md:table">
                  <caption className="sr-only">
                    Ranking interno de experiencia del gremio {report.guild.name}
                  </caption>
                  <thead>
                    <tr className="text-sm text-dim">
                      <th scope="col" className={`${thBase} pl-2 text-left`}>
                        #
                      </th>
                      <th scope="col" className={`${thBase} w-full text-left`}>
                        Miembro
                      </th>
                      <GuildSortableTh
                        label="Nivel"
                        sortKey="level"
                        sort={sort}
                        onSort={changeSort}
                        className="hidden lg:table-cell"
                      />
                      <th scope="col" className={`${thBase} hidden text-right lg:table-cell`}>
                        Aporte ({shareLabel[shareMetric]})
                      </th>
                      <GuildSortableTh
                        label="EXP/h"
                        sortKey="perHour"
                        sort={sort}
                        onSort={changeSort}
                      />
                      <GuildSortableTh
                        label="Hoy"
                        sortKey="day"
                        sort={sort}
                        onSort={changeSort}
                      />
                      <GuildSortableTh
                        label="Semana"
                        sortKey="week"
                        sort={sort}
                        onSort={changeSort}
                      />
                      <GuildSortableTh
                        label="Mes"
                        sortKey="month"
                        sort={sort}
                        onSort={changeSort}
                      />
                      <th scope="col" className={`${thBase} hidden text-right xl:table-cell`}>
                        Conexión
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedMembers.map((m, idx) => {
                      const pos = idx + 1;
                      const lvlDelta = levelGainFor(m);
                      const share = sharePctFor(m);

                      return (
                        <tr
                          key={m.id}
                          onClick={() => {
                            if (m.inRanking) onSelectPlayer(toPlayerRow(m));
                          }}
                          className={`border-b border-line/60 transition-colors ${
                            m.inRanking ? "cursor-pointer hover:bg-panel" : "opacity-80"
                          }`}
                        >
                          <td
                            className={`py-3 pr-3 pl-2 font-display font-semibold tabular-nums ${
                              pos <= 3 && m.inRanking ? "text-gold" : "text-dim"
                            }`}
                          >
                            {pos}
                          </td>
                          <td className="w-full max-w-0 px-3 py-3">
                            <div className="flex items-center gap-2">
                              {m.inRanking ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSelectPlayer(toPlayerRow(m));
                                  }}
                                  className="truncate rounded-sm text-left font-medium underline-offset-4 hover:underline"
                                >
                                  {m.name}
                                </button>
                              ) : (
                                <a
                                  href={`https://grindhero.online/es/characters/${m.id}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="truncate rounded-sm font-medium underline decoration-dim/50 underline-offset-4 hover:text-gold"
                                >
                                  {m.name} ↗
                                </a>
                              )}
                              <RoleBadge role={m.role} />
                            </div>
                            <span className="mt-0.5 block text-sm text-dim">
                              <span className="whitespace-nowrap">
                                {m.classId != null ? classLabel(m.classId) : "Fuera del ranking"}
                              </span>
                              <span className="whitespace-nowrap lg:hidden">
                                {" · "}Nivel {formatNumber(m.level)}
                              </span>
                              {m.rank != null && (
                                <span className="whitespace-nowrap">
                                  {` · #${formatNumber(m.rank)} global`}
                                </span>
                              )}
                              {m.schedule && (
                                <span className="whitespace-nowrap text-gold/85">
                                  {` · ${m.schedule.range} (${m.schedule.period})`}
                                </span>
                              )}
                              {m.active && (
                                <span className="whitespace-nowrap text-gain">
                                  {" · "}subiendo ahora
                                </span>
                              )}
                            </span>
                          </td>
                          <td className="hidden px-3 py-3 text-right whitespace-nowrap tabular-nums lg:table-cell">
                            <span>{formatNumber(m.level)}</span>
                            {lvlDelta !== 0 && (
                              <span
                                className={`ml-1.5 text-xs font-medium ${gainTone(lvlDelta)}`}
                              >
                                {lvlDelta > 0 ? `+${lvlDelta}` : lvlDelta}
                              </span>
                            )}
                          </td>
                          <td className="hidden px-3 py-3 text-right whitespace-nowrap tabular-nums lg:table-cell">
                            {share != null && share > 0 ? (
                              <div className="ml-auto w-20">
                                <span className="block text-xs text-fg">
                                  {pctFormat.format(share)}%
                                </span>
                                <span
                                  aria-hidden="true"
                                  className="mt-1 block h-1 overflow-hidden rounded-full bg-raised"
                                >
                                  <span
                                    className="block h-full rounded-full bg-gold"
                                    style={{ width: `${Math.max(share, 3)}%` }}
                                  />
                                </span>
                              </div>
                            ) : (
                              <span className="text-dim">—</span>
                            )}
                          </td>
                          <td
                            className={`px-3 py-3 text-right font-medium whitespace-nowrap tabular-nums ${
                              m.perHour != null ? gainTone(m.perHour) : "text-dim"
                            } ${sort.key === "perHour" ? "bg-raised/50" : ""}`}
                          >
                            {m.perHour != null ? formatGain(m.perHour) : "—"}
                          </td>
                          {(["day", "week", "month"] as const).map((k) => {
                            const val = m[k];
                            return (
                              <td
                                key={k}
                                className={`px-3 py-3 text-right font-medium whitespace-nowrap tabular-nums ${
                                  val != null ? gainTone(val) : "text-dim"
                                } ${sort.key === k ? "bg-raised/50" : ""}`}
                              >
                                {val != null ? formatGain(val) : "—"}
                              </td>
                            );
                          })}
                          <td className="hidden py-3 pr-2 pl-3 text-right text-sm whitespace-nowrap text-dim xl:table-cell">
                            {m.lastSeenAt
                              ? relativeTime(m.lastSeenAt, now)
                              : m.joinedAt
                                ? `ingreso ${formatCalendarShort(m.joinedAt.slice(0, 10))}`
                                : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                {/* Mobile cards */}
                <ul className="mt-4 divide-y divide-line/60 border-y border-line/60 md:hidden">
                  {sortedMembers.map((m, idx) => {
                    const pos = idx + 1;
                    const lvlDelta = levelGainFor(m);
                    const share = sharePctFor(m);

                    const content = (
                      <>
                        <span className="flex items-baseline gap-3">
                          <span
                            className={`w-8 shrink-0 font-display font-semibold tabular-nums ${
                              pos <= 3 && m.inRanking ? "text-gold" : "text-dim"
                            }`}
                          >
                            {pos}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-medium">{m.name}</span>
                              <RoleBadge role={m.role} />
                            </span>
                            <span className="block text-sm text-dim">
                              {m.classId != null ? classLabel(m.classId) : "Fuera del ranking"} ·
                              Nivel {formatNumber(m.level)}
                              {lvlDelta !== 0 && (
                                <span
                                  className={`ml-1 font-medium whitespace-nowrap ${gainTone(lvlDelta)}`}
                                >
                                  ({lvlDelta > 0 ? `+${lvlDelta}` : lvlDelta} nv.)
                                </span>
                              )}
                              {m.schedule && (
                                <span className="block text-xs text-gold/90">
                                  Horario: {m.schedule.range} ({m.schedule.period})
                                </span>
                              )}
                              {m.active && (
                                <span className="block text-gain">subiendo ahora</span>
                              )}
                            </span>
                          </span>
                          <span className="shrink-0 text-right">
                            <span className="block text-xs text-dim">EXP/h</span>
                            <span
                              className={`block font-medium tabular-nums ${
                                m.perHour != null ? gainTone(m.perHour) : "text-dim"
                              }`}
                            >
                              {m.perHour != null ? formatGain(m.perHour, true) : "—"}
                            </span>
                          </span>
                        </span>
                        <span className="mt-2.5 grid grid-cols-3 gap-2 pl-11">
                          {(
                            [
                              ["Hoy", m.day],
                              ["Semana", m.week],
                              ["Mes", m.month],
                            ] as const
                          ).map(([lbl, val]) => (
                            <span key={lbl} className="min-w-0">
                              <span className="block text-xs text-dim">{lbl}</span>
                              <span
                                className={`block font-medium tabular-nums ${
                                  val != null ? gainTone(val) : "text-dim"
                                }`}
                              >
                                {val != null ? formatGain(val, true) : "—"}
                              </span>
                            </span>
                          ))}
                        </span>
                        {share != null && share > 0 && (
                          <span className="mt-2 block pl-11 text-xs text-dim tabular-nums">
                            Aporte ({shareLabel[shareMetric]}):{" "}
                            <span className="text-fg">{pctFormat.format(share)}%</span>
                          </span>
                        )}
                      </>
                    );

                    return (
                      <li key={m.id}>
                        {m.inRanking ? (
                          <button
                            type="button"
                            onClick={() => onSelectPlayer(toPlayerRow(m))}
                            className="-mx-2 block w-[calc(100%+1rem)] rounded-md px-2 py-3.5 text-left transition-colors active:bg-panel"
                          >
                            {content}
                          </button>
                        ) : (
                          <a
                            href={`https://grindhero.online/es/characters/${m.id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="-mx-2 block w-[calc(100%+1rem)] rounded-md px-2 py-3.5 text-left opacity-80 transition-colors active:bg-panel"
                          >
                            {content}
                          </a>
                        )}
                      </li>
                    );
                  })}
                </ul>

                {report.guild.memberCount > report.guild.trackedCount && (
                  <p className="mt-3 text-sm text-dim">
                    Los miembros con «—» no aparecen actualmente en el ranking público de
                    experiencia de Grind Hero, así que no es posible medir sus variaciones cada 5
                    minutos.
                  </p>
                )}
              </>
            )}
          </section>
        </>
      )}
        </>
      )}
    </div>
  );
}

function RoleBadge({ role }: { role: number }) {
  if (role === 2) {
    return (
      <span className="shrink-0 rounded bg-gold/20 px-1.5 py-0.5 font-display text-xs font-semibold text-gold">
        {guildRoleName(role)}
      </span>
    );
  }
  if (role === 1) {
    return (
      <span className="shrink-0 rounded border border-line bg-raised px-1.5 py-0.5 text-xs text-dim">
        {guildRoleName(role)}
      </span>
    );
  }
  return null;
}

function GuildSortableTh({
  label,
  sortKey,
  sort,
  onSort,
  className = "",
}: {
  label: string;
  sortKey: GuildSortKey;
  sort: Sort;
  onSort: (key: GuildSortKey) => void;
  className?: string;
}) {
  const active = sort.key === sortKey;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      className={`${thBase} text-right ${className}`}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`-my-2 inline-flex min-h-9 flex-row-reverse items-center gap-1 rounded-sm font-medium transition-colors hover:text-fg ${
          active ? "text-gold" : ""
        }`}
      >
        {label}
        <span aria-hidden="true" className={`text-xs ${active ? "" : "opacity-0"}`}>
          {sort.dir === "asc" ? "▲" : "▼"}
        </span>
      </button>
    </th>
  );
}

const hourRange = (start: string) =>
  `${formatClock(start)}–${formatClock(new Date(Date.parse(start) + HOUR_MS).toISOString())}`;

function GuildHoursChart({
  hours,
  dayExp,
  dayGainers,
}: {
  hours: GuildHourBucket[];
  dayExp: number;
  dayGainers: number;
}) {
  const recorded = hours.filter((h) => h.gain != null);
  if (!recorded.some((h) => h.gain !== 0)) {
    return (
      <p className="mt-4 flex-1 rounded-lg border border-dashed border-line p-4 text-sm text-dim">
        Aún no hay variaciones horarias registradas para los miembros de este gremio en las
        últimas 24 horas. Se irán dibujando conforme avancen las lecturas de 5 minutos.
      </p>
    );
  }

  const maxGain = Math.max(0, ...recorded.map((b) => b.gain ?? 0));
  const maxLoss = Math.max(0, ...recorded.map((b) => -(b.gain ?? 0)));
  const span = maxGain + maxLoss || 1;
  const zeroFromTop = (maxGain / span) * 100;
  const lastIndex = hours.length - 1;
  const best = recorded.reduce((a, b) => ((b.gain ?? 0) > (a.gain ?? 0) ? b : a));

  return (
    <>
      <div
        role="img"
        aria-label={`Gráfico horario del gremio. Mejor hora: ${hourRange(best.start)} con ${formatGain(best.gain ?? 0)}.`}
        className="mt-4"
      >
        <p className="mb-1 text-xs text-dim tabular-nums">
          máx. {formatGain(maxGain, true)}
        </p>
        <div className="relative flex h-28 items-stretch gap-[2px] sm:gap-1">
          {hours.map((h, i) => {
            const gain = h.gain ?? 0;
            const size = `${Math.max((Math.abs(gain) / span) * 100, 2)}%`;
            const title =
              h.gain == null
                ? `${hourRange(h.start)}: sin datos`
                : `${hourRange(h.start)}: ${formatGain(gain)} (${h.activeMembers} sumaron)`;
            return (
              <div key={h.start} className="relative flex-1" title={title}>
                {gain > 0 && (
                  <div
                    className={`absolute inset-x-0 rounded-t-sm ${
                      i === lastIndex ? "bg-gold" : "bg-gain"
                    }`}
                    style={{ bottom: `${100 - zeroFromTop}%`, height: size }}
                  />
                )}
                {gain < 0 && (
                  <div
                    className="absolute inset-x-0 rounded-b-sm bg-loss"
                    style={{ top: `${zeroFromTop}%`, height: size }}
                  />
                )}
              </div>
            );
          })}
          <div
            className="pointer-events-none absolute inset-x-0 h-px bg-line"
            style={{ top: `${zeroFromTop}%` }}
          />
        </div>
        <div className="mt-1.5 flex justify-between text-xs text-dim">
          <span>{formatClock(hours[0].start)}</span>
          <span>ahora</span>
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-4 border-t border-line/70 pt-3.5 text-sm">
        <div>
          <dt className="text-xs text-dim">Mejor hora ({hourRange(best.start)})</dt>
          <dd className={`mt-0.5 font-medium tabular-nums ${gainTone(best.gain ?? 0)}`}>
            {formatGain(best.gain ?? 0)}
            <span className="block text-xs text-dim">
              {best.activeMembers}{" "}
              {best.activeMembers === 1 ? "miembro activo" : "miembros activos"}
            </span>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-dim">Generado hoy por el gremio</dt>
          <dd className={`mt-0.5 font-medium tabular-nums ${gainTone(dayExp)}`}>
            {formatGain(dayExp)}
            <span className="block text-xs text-dim">
              entre {formatNumber(dayGainers)}{" "}
              {dayGainers === 1 ? "miembro" : "miembros"}
            </span>
          </dd>
        </div>
      </dl>
    </>
  );
}
