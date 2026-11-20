"use client";

import { useEffect, useMemo, useState } from "react";
import { classColor } from "@/lib/class-colors";
import { className as classLabel, formatNumber } from "@/lib/format";
import type { PlayerRow } from "@/lib/stats";

const TOP_N = 200;

const es1 = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 });
const es2 = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 });

/**
 * Large EXP amounts in one consistent unit (Intl's compact Spanish format
 * switches between "6634 M" and "14,7 mil M", which is confusing side by side).
 */
function formatExp(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(a >= 1e11 ? es1 : es2).format(n / 1e9)} mil M`;
  if (a >= 1e6) return `${es1.format(n / 1e6)} M`;
  if (a >= 1e3) return `${es1.format(n / 1e3)} mil`;
  return es1.format(n);
}
const PAD = 18;
/** Below this width the map turns vertical so it can use the page's height. */
const VERTICAL_BREAKPOINT = 640;
const VERTICAL_LENGTH = 1100;
const LABEL_W = 60;
const AXIS_H = 34;
const MAX_SWARM_HEIGHT = 560;

type ScaleMode = "linear" | "log";
type Dot = { p: PlayerRow; x: number; y: number };
type Tick = { value: number; pos: number };

type Layout = {
  vertical: boolean;
  width: number;
  height: number;
  r: number;
  dots: Dot[];
  ticks: Tick[];
  swarmTop: number;
  swarmBottom: number;
};

type Props = {
  players: PlayerRow[];
  loading: boolean;
  onSelectPlayer: (player: PlayerRow) => void;
};

function niceStep(raw: number): number {
  const pow = 10 ** Math.floor(Math.log10(raw));
  const f = raw / pow;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * pow;
}

/**
 * Beeswarm: every point keeps its exact position along the EXP axis and is
 * nudged sideways only as much as needed to not overlap its neighbours.
 */
function swarm(items: { id: number; m: number }[], r: number) {
  const d = 2 * r + 1;
  const sorted = [...items].sort((a, b) => a.m - b.m);
  const placed: { m: number; c: number }[] = [];
  const out = new Map<number, { m: number; c: number }>();
  let maxC = 0;

  for (const it of sorted) {
    const near: { m: number; c: number }[] = [];
    for (let i = placed.length - 1; i >= 0 && it.m - placed[i].m < d; i--) near.push(placed[i]);

    const candidates = [0];
    for (const q of near) {
      const dm = it.m - q.m;
      const dc = Math.sqrt(Math.max(0, d * d - dm * dm));
      candidates.push(q.c + dc, q.c - dc);
    }
    candidates.sort((a, b) => Math.abs(a) - Math.abs(b));

    let c = candidates[candidates.length - 1];
    for (const cand of candidates) {
      if (near.every((q) => (q.m - it.m) ** 2 + (q.c - cand) ** 2 >= d * d - 0.5)) {
        c = cand;
        break;
      }
    }
    placed.push({ m: it.m, c });
    out.set(it.id, { m: it.m, c });
    maxC = Math.max(maxC, Math.abs(c));
  }
  return { out, maxC };
}

function computeLayout(top: PlayerRow[], width: number, scaleMode: ScaleMode): Layout | null {
  if (width <= 0 || top.length === 0) return null;
  const vertical = width < VERTICAL_BREAKPOINT;

  const values = top.map((p) => p.exp);
  const minV = Math.min(...values);
  const maxV = Math.max(...values);
  const lo = Math.log(Math.max(minV, 1));
  const hi = Math.log(Math.max(maxV, 1));
  const toUnit = (v: number) => {
    if (maxV === minV) return 0.5;
    if (scaleMode === "log") return (Math.log(Math.max(v, 1)) - lo) / (hi - lo);
    return (v - minV) / (maxV - minV);
  };

  const mainLen = vertical ? VERTICAL_LENGTH : width - 2 * PAD;
  const crossAvail = vertical ? width - LABEL_W - 2 * PAD : MAX_SWARM_HEIGHT;

  // Shrink the dots until the swarm fits the available space.
  let r = 7;
  let res = swarm(
    top.map((p) => ({ id: p.id, m: toUnit(p.exp) * mainLen })),
    r,
  );
  for (const next of [6, 5, 4, 3.5, 3]) {
    if (2 * res.maxC + 2 * r <= crossAvail) break;
    r = next;
    res = swarm(
      top.map((p) => ({ id: p.id, m: toUnit(p.exp) * mainLen })),
      r,
    );
  }

  let tickValues: number[] = [];
  if (scaleMode === "log") {
    for (let k = Math.floor(Math.log10(minV)); k <= Math.ceil(Math.log10(maxV)); k++) {
      for (const f of [1, 2, 5]) {
        const t = f * 10 ** k;
        if (t >= minV && t <= maxV) tickValues.push(t);
      }
    }
  } else if (maxV > minV) {
    const step = niceStep((maxV - minV) / (vertical ? 8 : 6));
    for (let t = Math.ceil(minV / step) * step; t <= maxV; t += step) tickValues.push(t);
  }
  if (tickValues.length === 0) tickValues = [minV, maxV];

  const crossHalf = res.maxC + r + 6;

  if (vertical) {
    const cx = LABEL_W + PAD + (width - LABEL_W - 2 * PAD) / 2;
    return {
      vertical,
      width,
      height: VERTICAL_LENGTH + 2 * PAD,
      r,
      dots: top.map((p) => {
        const pos = res.out.get(p.id) ?? { m: 0, c: 0 };
        return { p, x: cx + pos.c, y: PAD + (mainLen - pos.m) };
      }),
      ticks: tickValues.map((v) => ({ value: v, pos: PAD + (mainLen - toUnit(v) * mainLen) })),
      swarmTop: PAD,
      swarmBottom: PAD + mainLen,
    };
  }

  const cy = 14 + crossHalf;
  return {
    vertical,
    width,
    height: 14 + 2 * crossHalf + AXIS_H,
    r,
    dots: top.map((p) => {
      const pos = res.out.get(p.id) ?? { m: 0, c: 0 };
      return { p, x: PAD + pos.m, y: cy + pos.c };
    }),
    ticks: tickValues.map((v) => ({ value: v, pos: PAD + toUnit(v) * mainLen })),
    swarmTop: 8,
    swarmBottom: 14 + 2 * crossHalf,
  };
}

function catchUpText(chaser: PlayerRow, target: PlayerRow): string | null {
  if (chaser.day <= 0) return null;
  const gap = target.exp - chaser.exp;
  const closing = chaser.day - target.day;
  if (closing <= 0) return "Al ritmo de hoy no lo alcanza.";
  const days = gap / closing;
  if (days < 1) return "Al ritmo de hoy lo alcanzaría en menos de un día.";
  if (days > 60) return "Al ritmo de hoy tardaría más de 2 meses en alcanzarlo.";
  return `Al ritmo de hoy lo alcanzaría en unos ${Math.ceil(days)} días.`;
}

export function ExperienceMap({ players, loading, onSelectPlayer }: Props) {
  // Callback ref: the map container only mounts once data has arrived, so the
  // size observer must start when the element appears, not on first render.
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [scaleMode, setScaleMode] = useState<ScaleMode>("linear");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [focusClass, setFocusClass] = useState<number | null>(null);

  useEffect(() => {
    if (!container) return;
    const ro = new ResizeObserver((entries) => {
      setWidth(Math.floor(entries[0].contentRect.width));
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [container]);

  const top = useMemo(
    () =>
      players
        .filter((p) => p.rank >= 1 && p.rank <= TOP_N)
        .sort((a, b) => a.rank - b.rank),
    [players],
  );

  const layout = useMemo(() => computeLayout(top, width, scaleMode), [top, width, scaleMode]);

  const stats = useMemo(() => {
    if (top.length < 2) return null;
    const first = top[0];
    const last = top[top.length - 1];
    let maxGap = { gap: -1, from: top[0], to: top[1] };
    for (let i = 0; i < top.length - 1; i++) {
      const gap = top[i].exp - top[i + 1].exp;
      if (gap > maxGap.gap) maxGap = { gap, from: top[i], to: top[i + 1] };
    }
    return { first, last, span: first.exp - last.exp, maxGap, avgGap: (first.exp - last.exp) / (top.length - 1) };
  }, [top]);

  const classes = useMemo(() => {
    const counts = new Map<number, number>();
    for (const p of top) counts.set(p.classId, (counts.get(p.classId) ?? 0) + 1);
    return [...counts.entries()]
      .map(([classId, count]) => ({ classId, count }))
      .sort((a, b) => b.count - a.count || a.classId - b.classId);
  }, [top]);

  const selectedIndex = selectedId == null ? -1 : top.findIndex((p) => p.id === selectedId);
  const selected = selectedIndex >= 0 ? top[selectedIndex] : null;
  const dotById = useMemo(() => new Map(layout?.dots.map((d) => [d.p.id, d]) ?? []), [layout]);
  const selectedDot = selected ? dotById.get(selected.id) ?? null : null;
  const hoveredDot = hoveredId != null ? dotById.get(hoveredId) ?? null : null;

  const toggleSelect = (id: number) => {
    setSelectedId((prev) => (prev === id ? null : id));
    setHoveredId(null);
  };

  if (loading && top.length === 0) {
    return (
      <div role="status">
        <p className="text-sm text-dim">Cargando el mapa…</p>
        <div aria-hidden="true" className="mt-4 h-80 rounded-lg bg-panel motion-safe:animate-pulse" />
      </div>
    );
  }

  if (!loading && top.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-line px-5 py-10 text-center text-dim">
        Todavía no hay datos del ranking para dibujar el mapa.
      </p>
    );
  }

  const tooltipDot = hoveredDot && hoveredDot.p.id !== selected?.id ? hoveredDot : null;
  const leader = top[0];

  return (
    <div>
      {/* Header */}
      <section aria-labelledby="map-heading" className="rounded-lg border border-line bg-panel p-5 sm:p-6">
        <p className="font-display text-xs font-semibold tracking-[0.14em] text-gold uppercase">
          Top {formatNumber(top.length)} · Endora (PvP)
        </p>
        <h2 id="map-heading" className="mt-1.5 font-display text-2xl font-bold text-balance sm:text-3xl">
          Mapa de distancias en experiencia
        </h2>
        <p className="mt-2 max-w-3xl text-sm text-pretty text-dim sm:text-base">
          Cada punto es un jugador, colocado según su experiencia total: cuanto más separados
          están dos puntos, más experiencia los distancia. El color indica la clase. Pulsa un
          punto para ver a qué distancia está de los demás.
        </p>

        {stats && (
          <dl className="mt-5 grid gap-4 border-t border-line/70 pt-4 sm:grid-cols-3">
            <div>
              <dt className="text-sm text-dim">Del #1 al #{stats.last.rank}</dt>
              <dd className="mt-0.5 font-display text-xl font-bold text-fg tabular-nums">
                {formatExp(stats.span)} EXP
              </dd>
            </div>
            <div>
              <dt className="text-sm text-dim">Mayor brecha entre puestos seguidos</dt>
              <dd className="mt-0.5 font-display text-xl font-bold text-gold tabular-nums">
                {formatExp(stats.maxGap.gap)} EXP
              </dd>
              <p className="truncate text-xs text-dim">
                #{stats.maxGap.from.rank} {stats.maxGap.from.name} → #{stats.maxGap.to.rank}{" "}
                {stats.maxGap.to.name}
              </p>
            </div>
            <div>
              <dt className="text-sm text-dim">Brecha media entre puestos</dt>
              <dd className="mt-0.5 font-display text-xl font-bold text-fg tabular-nums">
                {formatExp(stats.avgGap)} EXP
              </dd>
            </div>
          </dl>
        )}
      </section>

      {/* Controls */}
      <div className="mt-6 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div
          role="group"
          aria-label="Escala del mapa"
          className="inline-flex self-start rounded-md border border-line bg-panel p-1"
        >
          {(
            [
              ["linear", "Distancia real"],
              ["log", "Ampliar la zona baja"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={scaleMode === key}
              onClick={() => setScaleMode(key)}
              className={`min-h-9 rounded px-3 text-sm font-medium whitespace-nowrap transition-colors ${
                scaleMode === key ? "bg-gold font-display font-semibold text-ink" : "text-dim hover:text-fg"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="lg:w-80">
          <label htmlFor="map-player" className="sr-only">
            Elegir un jugador del mapa
          </label>
          <select
            id="map-player"
            value={selectedId ?? ""}
            onChange={(e) => setSelectedId(e.target.value ? Number(e.target.value) : null)}
            className="h-11 w-full rounded-md border border-line bg-panel px-3 text-base text-fg transition-colors hover:border-dim/60"
          >
            <option value="">Elegir jugador…</option>
            {top.map((p) => (
              <option key={p.id} value={p.id}>
                #{p.rank} · {p.name} ({classLabel(p.classId)})
              </option>
            ))}
          </select>
        </div>
      </div>
      {scaleMode === "log" && (
        <p className="mt-2 text-sm text-dim">
          Escala logarítmica: separa a los jugadores del fondo del top, pero las distancias ya
          no son proporcionales a la experiencia.
        </p>
      )}

      {/* Legend */}
      <div className="mt-4 flex flex-wrap gap-1.5" role="group" aria-label="Clases (pulsa para resaltar)">
        {classes.map((c) => {
          const active = focusClass === c.classId;
          return (
            <button
              key={c.classId}
              type="button"
              aria-pressed={active}
              onClick={() => setFocusClass((prev) => (prev === c.classId ? null : c.classId))}
              className={`inline-flex min-h-9 items-center gap-2 rounded-md border px-2.5 text-xs font-medium transition-colors tabular-nums ${
                active ? "border-gold bg-gold/15 text-fg" : "border-line bg-panel text-fg hover:bg-raised"
              }`}
            >
              <span
                aria-hidden="true"
                className="size-2.5 rounded-full"
                style={{ backgroundColor: classColor(c.classId) }}
              />
              {classLabel(c.classId)} · {c.count}
            </button>
          );
        })}
      </div>

      {/* Map */}
      <div
        ref={setContainer}
        className="relative mt-4 overflow-hidden rounded-lg border border-line bg-panel"
      >
        {layout ? (
          <svg
            width={layout.width}
            height={layout.height}
            role="img"
            aria-label={
              stats
                ? `Mapa del top ${top.length} por experiencia total. Del #1 al #${stats.last.rank} hay ${formatExp(stats.span)} de experiencia.`
                : "Mapa del top por experiencia total."
            }
            className="block"
          >
            {layout.ticks.map((t) =>
              layout.vertical ? (
                <g key={t.value}>
                  <line x1={LABEL_W} x2={layout.width - 8} y1={t.pos} y2={t.pos} className="stroke-line" />
                  <text
                    x={LABEL_W - 6}
                    y={t.pos}
                    textAnchor="end"
                    dominantBaseline="middle"
                    className="fill-dim text-[10px]"
                  >
                    {formatExp(t.value)}
                  </text>
                </g>
              ) : (
                <g key={t.value}>
                  <line x1={t.pos} x2={t.pos} y1={layout.swarmTop} y2={layout.swarmBottom} className="stroke-line" />
                  <text x={t.pos} y={layout.swarmBottom + 20} textAnchor="middle" className="fill-dim text-[11px]">
                    {formatExp(t.value)}
                  </text>
                </g>
              ),
            )}

            {selectedDot &&
              (layout.vertical ? (
                <line
                  x1={LABEL_W}
                  x2={layout.width - 8}
                  y1={selectedDot.y}
                  y2={selectedDot.y}
                  className="stroke-gold/60"
                  strokeDasharray="4 4"
                />
              ) : (
                <line
                  x1={selectedDot.x}
                  x2={selectedDot.x}
                  y1={layout.swarmTop}
                  y2={layout.swarmBottom}
                  className="stroke-gold/60"
                  strokeDasharray="4 4"
                />
              ))}

            {layout.dots.map((d) => {
              const isSelected = d.p.id === selected?.id;
              const isHovered = d.p.id === hoveredId;
              const dimmed = focusClass != null && d.p.classId !== focusClass;
              return (
                <circle
                  key={d.p.id}
                  cx={d.x}
                  cy={d.y}
                  r={isSelected ? layout.r + 2 : layout.r}
                  fill={classColor(d.p.classId)}
                  fillOpacity={dimmed ? 0.12 : 0.95}
                  stroke={isSelected || isHovered ? "#ffffff" : "#0c0e11"}
                  strokeWidth={isSelected ? 2.5 : isHovered ? 2 : 1}
                  strokeOpacity={dimmed && !isSelected ? 0.3 : 1}
                  className="cursor-pointer"
                  onPointerEnter={(e) => {
                    if (e.pointerType === "mouse") setHoveredId(d.p.id);
                  }}
                  onPointerLeave={() => setHoveredId((prev) => (prev === d.p.id ? null : prev))}
                  onClick={() => toggleSelect(d.p.id)}
                />
              );
            })}

            {selectedDot && tooltipDot && (
              <g pointerEvents="none">
                <line
                  x1={selectedDot.x}
                  y1={selectedDot.y}
                  x2={tooltipDot.x}
                  y2={tooltipDot.y}
                  stroke="#ece8df"
                  strokeWidth={1.5}
                  strokeDasharray="3 3"
                />
                <text
                  x={(selectedDot.x + tooltipDot.x) / 2}
                  y={(selectedDot.y + tooltipDot.y) / 2 - 6}
                  textAnchor="middle"
                  className="fill-fg text-[11px] font-semibold"
                  paintOrder="stroke"
                  stroke="#14171c"
                  strokeWidth={4}
                >
                  Δ {formatExp(Math.abs(tooltipDot.p.exp - selectedDot.p.exp))}
                </text>
              </g>
            )}

            {(() => {
              const d = dotById.get(leader.id);
              if (!d) return null;
              return (
                <text
                  x={layout.vertical ? d.x : d.x - layout.r - 6}
                  y={layout.vertical ? d.y + layout.r + 14 : d.y - layout.r - 6}
                  textAnchor={layout.vertical ? "middle" : "end"}
                  className="pointer-events-none fill-gold text-[11px] font-semibold"
                  paintOrder="stroke"
                  stroke="#14171c"
                  strokeWidth={4}
                >
                  #1 {leader.name}
                </text>
              );
            })()}
          </svg>
        ) : (
          <div aria-hidden="true" className="h-80 motion-safe:animate-pulse" />
        )}

        {layout && tooltipDot && (
          <div
            className="pointer-events-none absolute z-10 w-56 rounded-md border border-line bg-ink/95 p-3 text-sm shadow-xl"
            style={{
              left: Math.min(Math.max(tooltipDot.x + 12, 8), layout.width - 232),
              top: tooltipDot.y > 150 ? tooltipDot.y - 12 : tooltipDot.y + 16,
              transform: tooltipDot.y > 150 ? "translateY(-100%)" : undefined,
            }}
          >
            <p className="flex items-center gap-2 font-medium text-fg">
              <span
                aria-hidden="true"
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: classColor(tooltipDot.p.classId) }}
              />
              <span className="truncate">
                #{tooltipDot.p.rank} {tooltipDot.p.name}
              </span>
            </p>
            <p className="text-xs text-dim">
              {classLabel(tooltipDot.p.classId)} · Nv. {formatNumber(tooltipDot.p.level)}
            </p>
            <p className="mt-1 tabular-nums text-fg">{formatNumber(tooltipDot.p.exp)} EXP</p>
            <p className="mt-1 text-xs tabular-nums text-gold">
              {selected
                ? tooltipDot.p.exp >= selected.exp
                  ? `${formatExp(tooltipDot.p.exp - selected.exp)} por encima de ${selected.name}`
                  : `${formatExp(selected.exp - tooltipDot.p.exp)} por debajo de ${selected.name}`
                : tooltipDot.p.rank === 1
                  ? "Líder del ranking"
                  : `A ${formatExp(leader.exp - tooltipDot.p.exp)} del #1`}
            </p>
          </div>
        )}
      </div>
      {layout && (
        <p className="mt-2 text-xs text-dim">
          {layout.vertical
            ? "Arriba, más experiencia. Los puntos se apilan a los lados cuando están muy cerca."
            : "A la derecha, más experiencia. Los puntos se apilan arriba y abajo cuando están muy cerca."}
        </p>
      )}

      {/* Selected player */}
      <section aria-labelledby="map-selected" className="mt-6 rounded-lg border border-line bg-panel p-5">
        <h3 id="map-selected" className="sr-only">
          Distancias del jugador seleccionado
        </h3>
        {!selected ? (
          <p className="text-sm text-dim">
            Pulsa un punto del mapa o elige un jugador para ver cuánta experiencia lo separa del
            #1 y de sus rivales más cercanos.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="size-3 shrink-0 rounded-full"
                    style={{ backgroundColor: classColor(selected.classId) }}
                  />
                  <span className="truncate font-display text-xl font-bold">
                    #{selected.rank} {selected.name}
                  </span>
                </p>
                <p className="mt-0.5 text-sm text-dim tabular-nums">
                  {classLabel(selected.classId)} · Nivel {formatNumber(selected.level)} ·{" "}
                  {formatNumber(selected.exp)} EXP
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => onSelectPlayer(selected)}
                  className="h-10 rounded-md bg-gold px-4 text-sm font-semibold text-ink transition-colors hover:bg-[#f3c466]"
                >
                  Ver ficha
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="h-10 rounded-md border border-line px-3 text-sm font-medium transition-colors hover:bg-raised"
                >
                  Quitar
                </button>
              </div>
            </div>

            <dl className="mt-4 grid gap-3 sm:grid-cols-3">
              <div className="rounded-md border border-line bg-ink/50 p-3">
                <dt className="text-xs text-dim">Distancia al #1</dt>
                <dd className="mt-0.5 font-display text-lg font-semibold tabular-nums">
                  {selected.rank === 1 ? "Es el líder" : `${formatExp(leader.exp - selected.exp)} EXP`}
                </dd>
                {selected.rank !== 1 && (
                  <p className="text-xs text-dim tabular-nums">
                    {formatNumber(leader.level - selected.level)} niveles por debajo de {leader.name}
                  </p>
                )}
              </div>
              {(
                [
                  ["Al de arriba", top[selectedIndex - 1]],
                  ["Al de abajo", top[selectedIndex + 1]],
                ] as const
              ).map(([label, other]) => (
                <div key={label} className="rounded-md border border-line bg-ink/50 p-3">
                  <dt className="text-xs text-dim">{label}</dt>
                  {other ? (
                    <>
                      <dd className="mt-0.5 font-display text-lg font-semibold tabular-nums">
                        {formatExp(Math.abs(other.exp - selected.exp))} EXP
                      </dd>
                      <p className="truncate text-xs text-dim">
                        #{other.rank} {other.name} ({classLabel(other.classId)})
                      </p>
                      {label === "Al de arriba" && (
                        <p className="mt-1 text-xs text-gold">{catchUpText(selected, other) ?? ""}</p>
                      )}
                    </>
                  ) : (
                    <dd className="mt-0.5 text-sm text-dim">—</dd>
                  )}
                </div>
              ))}
            </dl>

            <h4 className="mt-5 text-sm font-medium text-dim">Rivales más cercanos</h4>
            <ul className="mt-2 divide-y divide-line/60">
              {[
                ...top.slice(Math.max(0, selectedIndex - 4), selectedIndex),
                ...top.slice(selectedIndex + 1, selectedIndex + 5),
              ].map((p) => {
                const above = p.exp > selected.exp;
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(p.id)}
                      className="-mx-2 flex min-h-10 w-[calc(100%+1rem)] items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-raised"
                    >
                      <span className="w-10 shrink-0 font-display font-semibold text-dim tabular-nums">
                        #{p.rank}
                      </span>
                      <span
                        aria-hidden="true"
                        className="size-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: classColor(p.classId) }}
                      />
                      <span className="min-w-0 flex-1 truncate">{p.name}</span>
                      <span className={`shrink-0 tabular-nums ${above ? "text-loss" : "text-gain"}`}>
                        {above ? "+" : "−"}
                        {formatExp(Math.abs(p.exp - selected.exp))}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-xs text-dim">
              En rojo, cuánto le sacan los de arriba; en verde, cuánto le saca a los de abajo.
            </p>
          </>
        )}
      </section>
    </div>
  );
}
