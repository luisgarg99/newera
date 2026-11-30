"use client";

import { useEffect, useRef, useState } from "react";
import {
  className as classLabel,
  formatCalendarDay,
  formatCalendarShort,
  formatClock,
  formatDateTime,
  formatDuration,
  formatGain,
  formatNumber,
  gainTone,
} from "@/lib/format";
import type { Bucket, PlayerRow, PlayerScheduleDetail } from "@/lib/stats";

type HistoryState =
  | { forId: number; status: "loading" }
  | { forId: number; status: "error" }
  | {
      forId: number;
      status: "ready";
      hours: Bucket[];
      days: Bucket[];
      schedule: PlayerScheduleDetail;
    };

type Props = {
  player: PlayerRow | null;
  timeZone: string;
  onClose: () => void;
};

const HOUR_MS = 3_600_000;

export function PlayerDialog({ player, timeZone, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [history, setHistory] = useState<HistoryState | null>(null);
  const [attempt, setAttempt] = useState(0);
  const playerId = player?.id ?? null;

  // The native <dialog> gives us focus trapping, Escape and focus return.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (playerId != null && !dialog.open) dialog.showModal();
    if (playerId == null && dialog.open) dialog.close();
  }, [playerId]);

  useEffect(() => {
    if (playerId == null) return;
    const controller = new AbortController();

    fetch(`/api/players/${playerId}?tz=${encodeURIComponent(timeZone)}`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then(
        (body: {
          hours: Bucket[];
          days: Bucket[];
          schedule: PlayerScheduleDetail;
        }) => {
          setHistory({
            forId: playerId,
            status: "ready",
            hours: body.hours,
            days: body.days,
            schedule: body.schedule,
          });
        },
      )
      .catch(() => {
        if (!controller.signal.aborted) setHistory({ forId: playerId, status: "error" });
      });

    return () => controller.abort();
  }, [playerId, timeZone, attempt]);

  const current = history && history.forId === playerId ? history : null;
  const briefSchedule =
    current?.status === "ready"
      ? current.schedule.summary
      : (player?.schedule ?? null);

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onClick={(event) => {
        // A click on the dialog element itself is a click on the backdrop.
        if (event.target === dialogRef.current) dialogRef.current?.close();
      }}
      aria-labelledby="player-dialog-title"
      className="m-auto max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-2xl overflow-y-auto rounded-xl border border-line bg-panel p-0 text-fg shadow-2xl backdrop:bg-black/70"
    >
      {player && (
        <div className="p-5 sm:p-7">
          <header className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm text-dim">
                <span className="whitespace-nowrap">
                  <span className="font-display font-semibold text-gold">#{player.rank}</span> en el
                  ranking
                </span>{" "}
                · {classLabel(player.classId)} ·{" "}
                <span className="whitespace-nowrap">Nivel {formatNumber(player.level)}</span>
              </p>
              <h2
                id="player-dialog-title"
                className="mt-1 font-display text-2xl font-bold break-words sm:text-3xl"
              >
                {player.name}
              </h2>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-dim tabular-nums">
                <span>{formatNumber(player.exp)} de experiencia total</span>
                {player.active && <span className="text-gain">· subiendo ahora</span>}
                {briefSchedule && (
                  <span className="inline-flex items-center gap-1.5 rounded border border-gold/35 bg-gold/10 px-2 py-0.5 text-xs font-medium text-gold">
                    Horario: {briefSchedule.range} ({briefSchedule.period})
                  </span>
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              aria-label="Cerrar"
              className="-mt-1 -mr-1 grid size-11 shrink-0 place-items-center rounded-md text-dim transition-colors hover:bg-raised hover:text-fg"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </header>

          <dl className="mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-4">
            {(
              [
                ["EXP/h", player.perHour],
                ["Hoy", player.day],
                ["Esta semana", player.week],
                ["Este mes", player.month],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="min-w-0 bg-ink px-3.5 py-3">
                <dt className="text-xs text-dim sm:text-sm">{label}</dt>
                <dd
                  className={`mt-1 font-display text-sm font-semibold tabular-nums sm:text-[15px] ${gainTone(value)}`}
                >
                  {formatGain(value)}
                </dd>
              </div>
            ))}
          </dl>

          {(!current || current.status === "loading") && (
            <div role="status" className="mt-7 space-y-4">
              <span className="sr-only">Cargando historial…</span>
              <div className="h-44 rounded-lg bg-raised motion-safe:animate-pulse" />
              <div className="h-40 rounded-lg bg-raised motion-safe:animate-pulse" />
            </div>
          )}

          {current?.status === "error" && (
            <div className="mt-7 rounded-lg border border-line p-4">
              <p className="text-sm">No se pudo cargar el historial de este jugador.</p>
              <button
                type="button"
                onClick={() => {
                  setHistory({ forId: player.id, status: "loading" });
                  setAttempt((n) => n + 1);
                }}
                className="mt-3 h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised"
              >
                Reintentar
              </button>
            </div>
          )}

          {current?.status === "ready" && (
            <>
              <section className="mt-7" aria-labelledby="player-schedule-title">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h3 id="player-schedule-title" className="font-display text-lg font-semibold">
                      Horario habitual de juego
                    </h3>
                    <p className="text-sm text-dim">
                      Distribución de sus horas activas (00:00–23:00 en tu hora local)
                    </p>
                  </div>
                  {current.schedule.summary && (
                    <span className="rounded-md border border-gold/40 bg-gold/15 px-2.5 py-1 font-display text-xs font-semibold text-gold tabular-nums sm:text-sm">
                      Franja: {current.schedule.summary.range} · {current.schedule.summary.period}
                    </span>
                  )}
                </div>
                <PlayScheduleSection schedule={current.schedule} />
              </section>

              <section className="mt-8" aria-labelledby="player-hours-title">
                <h3 id="player-hours-title" className="font-display text-lg font-semibold">
                  Experiencia por hora
                </h3>
                <p className="text-sm text-dim">Últimas 24 horas</p>
                <Hours hours={current.hours} />
              </section>

              <section className="mt-8" aria-labelledby="player-days-title">
                <h3 id="player-days-title" className="font-display text-lg font-semibold">
                  Experiencia por día
                </h3>
                <p className="text-sm text-dim">Últimos 30 días</p>
                <Days days={current.days} trackedSince={player.trackedSince} />
              </section>
            </>
          )}

          <p className="mt-6 border-t border-line pt-2 text-sm">
            <a
              href={`https://grindhero.online/es/characters/${player.id}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center font-medium text-gold underline decoration-gold/40 underline-offset-4 hover:decoration-gold"
            >
              Ver personaje en grindhero.online
              <span aria-hidden="true">&nbsp;↗</span>
              <span className="sr-only"> (se abre en una pestaña nueva)</span>
            </a>
          </p>
        </div>
      )}
    </dialog>
  );
}

const padHour = (h: number) => `${String(h).padStart(2, "0")}:00`;

function PlayScheduleSection({ schedule }: { schedule: PlayerScheduleDetail }) {
  const maxMin = Math.max(0, ...schedule.hoursOfDay.map((h) => h.minutes));

  if (maxMin <= 0 || !schedule.summary) {
    return (
      <p className="mt-4 rounded-lg border border-dashed border-line p-4 text-sm text-dim">
        Aún no hay suficientes lecturas de conexión para trazar el horario habitual de este
        jugador. Se irá completando automáticamente cada 5 minutos.
      </p>
    );
  }

  const peakH = schedule.summary.peakHour;
  const peakLabel = `${padHour(peakH)}–${padHour((peakH + 1) % 24)}`;

  return (
    <div className="mt-4 rounded-lg border border-line bg-ink/50 p-4">
      {/* Top summary row */}
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-dim">Franja principal</dt>
          <dd className="mt-0.5 font-display font-semibold text-gold tabular-nums">
            {schedule.summary.range}{" "}
            <span className="font-sans text-xs font-normal text-dim">
              ({schedule.summary.period})
            </span>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-dim">Hora pico</dt>
          <dd className="mt-0.5 font-display font-semibold text-fg tabular-nums">{peakLabel}</dd>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <dt className="text-xs text-dim">Jugado hoy / Estado</dt>
          <dd className="mt-0.5 font-medium tabular-nums">
            <span className="text-fg">{formatDuration(schedule.secondsToday)}</span>
            {schedule.online ? (
              <span className="ml-1.5 text-xs text-gain">
                · en línea
                {schedule.sessionSeconds && schedule.sessionSeconds >= 60
                  ? ` (${formatDuration(schedule.sessionSeconds)})`
                  : ""}
              </span>
            ) : (
              <span className="ml-1.5 text-xs text-dim">· desconectado</span>
            )}
          </dd>
        </div>
      </dl>

      {/* 24-hour clock bar chart (00h to 23h) */}
      <div
        role="img"
        aria-label={`Reloj de actividad de 24 horas. Franja habitual: ${schedule.summary.range} (${schedule.summary.period}). Hora pico: ${peakLabel}.`}
        className="mt-4"
      >
        <div className="flex h-20 items-end gap-[2px] sm:gap-1">
          {schedule.hoursOfDay.map(({ hour, minutes }) => {
            const isPeak = hour === peakH;
            const active = minutes > 0;
            const pct = active ? Math.max(Math.round((minutes / maxMin) * 100), 12) : 4;
            const range = `${padHour(hour)}–${padHour((hour + 1) % 24)}`;
            return (
              <div
                key={hour}
                title={
                  active
                    ? `${range}: actividad registrada (${minutes} min acumulados)`
                    : `${range}: sin actividad registrada`
                }
                className="flex h-full flex-1 flex-col justify-end"
              >
                <div
                  className={`w-full rounded-t-sm transition-all ${
                    isPeak
                      ? "bg-gold"
                      : active
                        ? "bg-gain/85"
                        : "bg-line/60"
                  }`}
                  style={{ height: `${pct}%` }}
                />
              </div>
            );
          })}
        </div>
        <div className="mt-1.5 flex justify-between text-[11px] text-dim tabular-nums">
          <span>00:00</span>
          <span>06:00</span>
          <span>12:00</span>
          <span>18:00</span>
          <span>23:00</span>
        </div>
      </div>

      {/* 4 Shifts breakdown */}
      <dl className="mt-4 grid grid-cols-2 gap-2 border-t border-line/60 pt-3 text-xs sm:grid-cols-4">
        {(
          [
            ["Madrugada", "00–06 h", schedule.shifts.madrugada],
            ["Mañana", "06–12 h", schedule.shifts.manana],
            ["Tarde", "12–19 h", schedule.shifts.tarde],
            ["Noche", "19–24 h", schedule.shifts.noche],
          ] as const
        ).map(([name, hrs, pct]) => {
          const isMain = schedule.summary?.period === name;
          return (
            <div
              key={name}
              className={`rounded-md border px-2.5 py-2 tabular-nums ${
                isMain
                  ? "border-gold/40 bg-gold/10 text-fg"
                  : "border-line/70 bg-panel/60 text-dim"
              }`}
            >
              <dt className="flex items-baseline justify-between gap-1">
                <span className={isMain ? "font-semibold text-gold" : "text-fg"}>{name}</span>
                <span className="text-[10px] text-dim">{hrs}</span>
              </dt>
              <dd className="mt-1 font-display text-sm font-semibold text-fg">{pct}%</dd>
            </div>
          );
        })}
      </dl>

      {/* Recent sessions if available */}
      {schedule.recentSessions.length > 0 && (
        <div className="mt-4 border-t border-line/60 pt-3">
          <p className="text-xs font-medium text-dim">Últimas sesiones registradas</p>
          <ul className="mt-2 grid gap-1.5 text-xs sm:grid-cols-2">
            {schedule.recentSessions.slice(0, 4).map((ses) => (
              <li
                key={ses.start}
                className="flex items-center justify-between gap-2 rounded border border-line/60 bg-panel/50 px-2.5 py-1.5 tabular-nums"
              >
                <span className="truncate text-dim">
                  {formatCalendarShort(ses.start.slice(0, 10))} · {formatClock(ses.start)}–
                  {ses.ongoing ? "ahora" : formatClock(ses.end)}
                </span>
                <span
                  className={`shrink-0 font-medium ${ses.ongoing ? "text-gain" : "text-fg"}`}
                >
                  {formatDuration(ses.durationSeconds)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

type Bar = { key: string; title: string; gain: number | null };

/** Bars above a zero line for gains and below it for losses. */
function BarChart({
  bars,
  ariaLabel,
  startLabel,
  endLabel,
}: {
  bars: Bar[];
  ariaLabel: string;
  startLabel: string;
  endLabel: string;
}) {
  const maxGain = Math.max(0, ...bars.map((b) => b.gain ?? 0));
  const maxLoss = Math.max(0, ...bars.map((b) => -(b.gain ?? 0)));
  const span = maxGain + maxLoss || 1;
  const zeroFromTop = (maxGain / span) * 100;
  const lastIndex = bars.length - 1;

  return (
    <div role="img" aria-label={ariaLabel} className="mt-4">
      <p className="mb-1 text-xs text-dim tabular-nums">máx. {formatGain(maxGain, true)}</p>
      <div className="relative flex h-32 items-stretch gap-[2px] sm:gap-1">
        {bars.map((b, i) => {
          const gain = b.gain ?? 0;
          const size = `${Math.max((Math.abs(gain) / span) * 100, 2)}%`;
          return (
            <div key={b.key} className="relative flex-1" title={b.title}>
              {gain > 0 && (
                <div
                  className={`absolute inset-x-0 rounded-t-sm ${i === lastIndex ? "bg-gold" : "bg-gain"}`}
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
        <span>{startLabel}</span>
        <span>{endLabel}</span>
      </div>
    </div>
  );
}

const hourRange = (start: string) =>
  `${formatClock(start)}–${formatClock(new Date(Date.parse(start) + HOUR_MS).toISOString())}`;

function Hours({ hours }: { hours: Bucket[] }) {
  const recorded = hours.filter((h) => h.gain != null);
  if (!recorded.some((h) => h.gain !== 0)) {
    return (
      <p className="mt-4 rounded-lg border border-dashed border-line p-4 text-sm text-dim">
        {recorded.length === 0
          ? "Todavía no hay lecturas de este jugador en las últimas 24 horas."
          : "No ha ganado experiencia en las últimas 24 horas registradas."}
      </p>
    );
  }

  const best = recorded.reduce((a, b) => ((b.gain ?? 0) > (a.gain ?? 0) ? b : a));
  const total = recorded.reduce((sum, h) => sum + (h.gain ?? 0), 0);

  return (
    <>
      <BarChart
        bars={hours.map((h) => ({
          key: h.key,
          gain: h.gain,
          title:
            h.gain == null
              ? `${hourRange(h.start)}: sin datos`
              : `${hourRange(h.start)}: ${formatGain(h.gain)}`,
        }))}
        ariaLabel={`Gráfico de experiencia por hora. Mejor hora: ${hourRange(best.start)} con ${formatGain(best.gain ?? 0)}.`}
        startLabel={formatClock(hours[0].start)}
        endLabel="ahora"
      />
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
        <div>
          <dt className="text-dim">Mejor hora ({hourRange(best.start)})</dt>
          <dd className={`font-medium tabular-nums ${gainTone(best.gain ?? 0)}`}>
            {formatGain(best.gain ?? 0)}
          </dd>
        </div>
        <div>
          <dt className="text-dim">Total en {recorded.length} h registradas</dt>
          <dd className={`font-medium tabular-nums ${gainTone(total)}`}>{formatGain(total)}</dd>
        </div>
      </dl>
    </>
  );
}

function Days({ days, trackedSince }: { days: Bucket[]; trackedSince: string | null }) {
  const recorded = days.filter((d) => d.gain != null);

  if (!recorded.some((d) => d.gain !== 0)) {
    return (
      <p className="mt-4 rounded-lg border border-dashed border-line p-4 text-sm text-dim">
        Todavía no se ha registrado experiencia ganada por este jugador
        {trackedSince ? ` desde que empezó su seguimiento (${formatDateTime(trackedSince)})` : ""}.
        El juego no publica historial, así que los días se van completando a partir de ahora.
      </p>
    );
  }

  const best = recorded.reduce((a, b) => ((b.gain ?? 0) > (a.gain ?? 0) ? b : a));
  const todayKey = days[days.length - 1].key;

  return (
    <>
      <BarChart
        bars={days.map((d) => ({
          key: d.key,
          gain: d.gain,
          title:
            d.gain == null
              ? `${formatCalendarDay(d.key)}: sin datos`
              : `${formatCalendarDay(d.key)}: ${formatGain(d.gain)}`,
        }))}
        ariaLabel={`Gráfico de experiencia diaria. Mejor día: ${formatCalendarDay(best.key)} con ${formatGain(best.gain ?? 0)}.`}
        startLabel={formatCalendarShort(days[0].key)}
        endLabel="hoy"
      />

      <table className="mt-5 w-full text-sm">
        <caption className="sr-only">Experiencia ganada por día</caption>
        <thead>
          <tr className="border-b border-line text-left text-dim">
            <th scope="col" className="py-2 pr-3 font-medium">
              Día
            </th>
            <th scope="col" className="py-2 pl-3 text-right font-medium">
              Experiencia
            </th>
            <th scope="col" className="py-2 pl-3 text-right font-medium">
              Nivel
            </th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {recorded
            .slice()
            .reverse()
            .map((d) => (
              <tr key={d.key} className="border-b border-line/60">
                <th scope="row" className="py-2.5 pr-3 text-left font-normal">
                  {d.key === todayKey ? "Hoy" : formatCalendarDay(d.key)}
                  {d.partial && <span className="text-dim"> · parcial</span>}
                </th>
                <td className={`py-2.5 pl-3 text-right font-medium ${gainTone(d.gain ?? 0)}`}>
                  {formatGain(d.gain ?? 0)}
                </td>
                <td className="py-2.5 pl-3 text-right text-dim">
                  {d.level != null ? formatNumber(d.level) : "—"}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
      {recorded.some((d) => d.partial) && (
        <p className="mt-3 text-xs text-dim">
          «Parcial»: el seguimiento de este jugador empezó durante ese día, así que solo cuenta
          desde la primera captura.
        </p>
      )}
    </>
  );
}
