"use client";

import { useEffect, useMemo, useState } from "react";
import { formatNumber, normalize } from "@/lib/format";
import {
  BONUS_CATEGORY_LABELS,
  type BonusCategory,
  getEffectMeta,
  type TitleBonus,
  type TitleEntry,
  type TitlesResponse,
} from "@/lib/titles";
import fallbackData from "@/lib/titles-fallback.json";

type CategoryFilter = "all" | BonusCategory;
type TargetFilter = "all" | "normal" | "miniboss" | "boss" | "special";
type SortKey = "easiest" | "power" | "hardest" | "name";
type ViewMode = "compact" | "grouped" | "table";

const CATEGORY_TONES: Record<
  BonusCategory,
  { pill: string; badge: string; dot: string }
> = {
  exp_loot: {
    pill: "border-gold/50 bg-gold/15 text-gold",
    badge: "border-gold/40 bg-gold/15 text-gold",
    dot: "#e9b44c",
  },
  attack: {
    pill: "border-[#ff7a6b]/50 bg-[#ff7a6b]/15 text-[#ff9588]",
    badge: "border-[#ff7a6b]/35 bg-[#ff7a6b]/15 text-[#ff9588]",
    dot: "#ff7a6b",
  },
  defense: {
    pill: "border-[#60a5fa]/50 bg-[#60a5fa]/15 text-[#93c5fd]",
    badge: "border-[#60a5fa]/35 bg-[#60a5fa]/15 text-[#93c5fd]",
    dot: "#60a5fa",
  },
  sustain: {
    pill: "border-gain/50 bg-gain/15 text-gain",
    badge: "border-gain/35 bg-gain/15 text-gain",
    dot: "#62d391",
  },
  utility: {
    pill: "border-[#c084fc]/50 bg-[#c084fc]/15 text-[#d8b4fe]",
    badge: "border-[#c084fc]/35 bg-[#c084fc]/15 text-[#d8b4fe]",
    dot: "#c084fc",
  },
};

const controlClass =
  "h-11 w-full rounded-md border border-line bg-panel px-3 text-base text-fg placeholder:text-dim/80 transition-colors hover:border-dim/60";

const thBase =
  "sticky top-0 z-10 border-b border-line bg-ink px-3 py-2.5 font-medium whitespace-nowrap";

function targetKindOf(entry: TitleEntry): Exclude<TargetFilter, "all"> {
  if (!entry.monster) return "special";
  if (entry.monster.category === "BOSS" || entry.requiredKills === 5) return "boss";
  if (entry.monster.category === "MINI-BOSS" || entry.requiredKills === 50) return "miniboss";
  return "normal";
}

function difficultyScore(entry: TitleEntry): number {
  if (!entry.monster) {
    return entry.acquisitionType === "completeBestiary" ? 1e12 : 1e11;
  }
  return entry.monster.experience * 1000 + entry.monster.maxHealth;
}

function maxBonusPower(entry: TitleEntry): number {
  return Math.max(0, ...entry.bonuses.map((b) => b.power));
}

function primaryCategory(entry: TitleEntry): BonusCategory {
  const first = entry.bonuses[0];
  return first ? getEffectMeta(first.effect).category : "utility";
}

export function TitlesSection() {
  const [titles, setTitles] = useState<TitleEntry[]>(() => fallbackData as TitleEntry[]);
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [effectFilter, setEffectFilter] = useState<string>("all");
  const [targetFilter, setTargetFilter] = useState<TargetFilter>("all");
  const [sort, setSort] = useState<SortKey>("easiest");
  const [viewMode, setViewMode] = useState<ViewMode>("compact");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/titles", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: TitlesResponse | null) => {
        if (body?.titles?.length) setTitles(body.titles);
      })
      .catch(() => {
        // Keep the built-in catalog snapshot on network errors.
      });
    return () => controller.abort();
  }, []);

  const categoryCounts = useMemo(() => {
    const counts: Record<BonusCategory, number> = {
      exp_loot: 0,
      attack: 0,
      defense: 0,
      sustain: 0,
      utility: 0,
    };
    for (const t of titles) {
      const seen = new Set<BonusCategory>();
      for (const b of t.bonuses) {
        seen.add(getEffectMeta(b.effect).category);
      }
      for (const c of seen) counts[c]++;
    }
    return counts;
  }, [titles]);

  const effectOptions = useMemo(() => {
    const map = new Map<string, { effect: string; label: string; category: BonusCategory; count: number }>();
    for (const t of titles) {
      for (const b of t.bonuses) {
        const meta = getEffectMeta(b.effect);
        if (category !== "all" && meta.category !== category) continue;
        const cur = map.get(b.effect);
        if (cur) cur.count++;
        else map.set(b.effect, { effect: b.effect, label: meta.label, category: meta.category, count: 1 });
      }
    }
    return [...map.values()].sort(
      (a, b) => b.count - a.count || a.label.localeCompare(b.label, "es"),
    );
  }, [titles, category]);

  const filtered = useMemo(() => {
    const needle = normalize(query);

    const list = titles.filter((t) => {
      if (
        category !== "all" &&
        !t.bonuses.some((b) => getEffectMeta(b.effect).category === category)
      ) {
        return false;
      }
      if (effectFilter !== "all" && !t.bonuses.some((b) => b.effect === effectFilter)) {
        return false;
      }
      if (targetFilter !== "all" && targetKindOf(t) !== targetFilter) {
        return false;
      }

      if (needle) {
        const monsterName = t.monster ? normalize(t.monster.name) : "";
        const titleName = normalize(t.titleName);
        const bonusText = t.bonuses
          .map((b) => {
            const meta = getEffectMeta(b.effect);
            return `${ normalize(meta.label) } ${ normalize(meta.formatShort(b.power)) } ${ normalize(meta.formatFull(b.power)) }`;
          })
          .join(" ");
        if (
          !monsterName.includes(needle) &&
          !titleName.includes(needle) &&
          !bonusText.includes(needle)
        ) {
          return false;
        }
      }

      return true;
    });

    return list.sort((a, b) => {
      switch (sort) {
        case "power":
          return (
            maxBonusPower(b) - maxBonusPower(a) ||
            difficultyScore(a) - difficultyScore(b) ||
            a.id - b.id
          );
        case "hardest": {
          // Keep single-monster entries ahead of special non-monster ones when sorting by monster difficulty.
          if (Boolean(a.monster) !== Boolean(b.monster)) return a.monster ? -1 : 1;
          return difficultyScore(b) - difficultyScore(a) || a.id - b.id;
        }
        case "name": {
          const nameA = a.monster?.name ?? a.titleName;
          const nameB = b.monster?.name ?? b.titleName;
          return nameA.localeCompare(nameB, "es") || a.id - b.id;
        }
        default:
          return difficultyScore(a) - difficultyScore(b) || a.id - b.id;
      }
    });
  }, [titles, category, effectFilter, targetFilter, sort, query]);

  const groupedByEffect = useMemo(() => {
    const groups = new Map<
      string,
      { effect: string; label: string; category: BonusCategory; entries: TitleEntry[] }
    >();
    for (const t of filtered) {
      for (const b of t.bonuses) {
        if (effectFilter !== "all" && b.effect !== effectFilter) continue;
        const meta = getEffectMeta(b.effect);
        if (category !== "all" && meta.category !== category) continue;
        let g = groups.get(b.effect);
        if (!g) {
          g = { effect: b.effect, label: meta.label, category: meta.category, entries: [] };
          groups.set(b.effect, g);
        }
        g.entries.push(t);
      }
    }
    return [...groups.values()].sort(
      (a, b) => b.entries.length - a.entries.length || a.label.localeCompare(b.label, "es"),
    );
  }, [filtered, category, effectFilter]);

  const hasFilters =
    category !== "all" ||
    effectFilter !== "all" ||
    targetFilter !== "all" ||
    query.trim() !== "";

  const clearFilters = () => {
    setCategory("all");
    setEffectFilter("all");
    setTargetFilter("all");
    setQuery("");
  };

  return (
    <div>
      {/* Header & quick category pills */}
      <section
        aria-labelledby="titles-heading"
        className="rounded-lg border border-line bg-panel p-5 sm:p-6"
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="max-w-3xl">
            <p className="font-display text-xs font-semibold tracking-[0.14em] text-gold uppercase">
              Catálogo del Bestiario · Grind Hero
            </p>
            <h2
              id="titles-heading"
              className="mt-1.5 font-display text-2xl font-bold text-balance sm:text-3xl"
            >
              Títulos de monstruos y bonificaciones
            </h2>
            <p className="mt-2 text-sm text-pretty text-dim sm:text-base">
              Consulta de un vistazo qué bonificación otorga cada monstruo al desbloquear sus{" "}
              <strong className="font-medium text-fg">5 estrellas</strong> en el bestiario (8.801
              bajas en monstruos normales, 50 en mini-jefes y 5 en jefes). Los efectos se aplican
              mientras llevas el título equipado.
            </p>
          </div>

          {/* View mode toggle */}
          <div
            role="group"
            aria-label="Modo de visualización"
            className="inline-flex shrink-0 self-start rounded-md border border-line bg-ink p-1"
          >
            {(
              [
                ["compact", "Tarjetas"],
                ["grouped", "Por bono"],
                ["table", "Tabla"],
              ] as const
            ).map(([key, label]) => {
              const active = viewMode === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setViewMode(key)}
                  className={`min-h-9 rounded px-3 text-sm font-medium whitespace-nowrap transition-colors ${
                    active
                      ? "bg-gold font-display font-semibold text-ink"
                      : "text-dim hover:text-fg"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Category filter pills */}
        <div
          role="group"
          aria-label="Filtrar por categoría de bonificación"
          className="mt-5 flex flex-wrap gap-2 border-t border-line/70 pt-4"
        >
          <button
            type="button"
            aria-pressed={category === "all"}
            onClick={() => {
              setCategory("all");
              setEffectFilter("all");
            }}
            className={`inline-flex min-h-9 items-center gap-2 rounded-md border px-3 text-xs font-semibold transition-colors tabular-nums sm:text-sm ${
              category === "all"
                ? "border-gold bg-gold text-ink"
                : "border-line bg-ink/60 text-fg hover:bg-raised"
            }`}
          >
            Todos · {titles.length}
          </button>

          {(Object.keys(BONUS_CATEGORY_LABELS) as BonusCategory[]).map((cat) => {
            const active = category === cat;
            const tone = CATEGORY_TONES[cat];
            return (
              <button
                key={cat}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setCategory((prev) => (prev === cat ? "all" : cat));
                  setEffectFilter("all");
                }}
                className={`inline-flex min-h-9 items-center gap-2 rounded-md border px-3 text-xs font-medium transition-colors tabular-nums sm:text-sm ${
                  active ? tone.pill : "border-line bg-ink/60 text-fg hover:bg-raised"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="size-2.5 rounded-full"
                  style={{ backgroundColor: tone.dot }}
                />
                {BONUS_CATEGORY_LABELS[cat]} · {categoryCounts[cat]}
              </button>
            );
          })}
        </div>
      </section>

      {/* Search & Filter controls */}
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.3fr)_15rem_13rem_14rem]">
        <div>
          <label htmlFor="titles-search" className="sr-only">
            Buscar monstruo, título o bonificación
          </label>
          <input
            id="titles-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar monstruo, bono (+EXP, crítico, defensa) o título…"
            autoComplete="off"
            spellCheck={false}
            className={controlClass}
          />
        </div>

        <div>
          <label htmlFor="titles-effect-filter" className="sr-only">
            Filtrar por bonificación específica
          </label>
          <select
            id="titles-effect-filter"
            value={effectFilter}
            onChange={(e) => setEffectFilter(e.target.value)}
            className={controlClass}
          >
            <option value="all">Bonificación: todas ({effectOptions.length})</option>
            {effectOptions.map((opt) => (
              <option key={opt.effect} value={opt.effect}>
                {opt.label} ({opt.count})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="titles-target-filter" className="sr-only">
            Filtrar por tipo de monstruo
          </label>
          <select
            id="titles-target-filter"
            value={targetFilter}
            onChange={(e) => setTargetFilter(e.target.value as TargetFilter)}
            className={controlClass}
          >
            <option value="all">Objetivo: todos</option>
            <option value="normal">Monstruos (8.801 bajas)</option>
            <option value="miniboss">Mini-Jefes (50 bajas)</option>
            <option value="boss">Jefes (5 bajas)</option>
            <option value="special">Especiales (Bestiario / Fundador)</option>
          </select>
        </div>

        <div>
          <label htmlFor="titles-sort" className="sr-only">
            Ordenar títulos por
          </label>
          <select
            id="titles-sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            className={controlClass}
          >
            <option value="easiest">Orden: más fáciles primero</option>
            <option value="power">Orden: mayor % de bono</option>
            <option value="hardest">Orden: más fuertes primero</option>
            <option value="name">Orden: monstruo (A–Z)</option>
          </select>
        </div>
      </div>

      {/* Status bar */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-dim">
        <p role="status">
          {filtered.length === titles.length
            ? `Mostrando los ${formatNumber(titles.length)} títulos del juego`
            : `Mostrando ${formatNumber(filtered.length)} de ${formatNumber(titles.length)} títulos`}
        </p>
        {hasFilters && (
          <button
            type="button"
            onClick={clearFilters}
            className="font-medium text-gold underline decoration-gold/40 underline-offset-4 hover:decoration-gold"
          >
            Quitar filtros
          </button>
        )}
      </div>

      {/* Empty state */}
      {filtered.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed border-line px-5 py-10 text-center">
          <p className="font-medium">Ningún monstruo o título coincide con la búsqueda</p>
          <p className="mt-1 text-sm text-dim">
            Prueba buscando por el nombre del monstruo (ej. «Rata», «Lich», «Dragón») o por la
            estadística (ej. «experiencia», «botín», «crítico»).
          </p>
          <button
            type="button"
            onClick={clearFilters}
            className="mt-4 h-11 rounded-md border border-line px-4 text-sm font-medium transition-colors hover:bg-raised"
          >
            Mostrar todos los títulos
          </button>
        </div>
      ) : viewMode === "compact" ? (
        /* Mode 1: Dense 2-column compact cards */
        <ul className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {filtered.map((entry) => (
            <CompactTitleCard
              key={entry.id}
              entry={entry}
              onFilterEffect={(eff) => setEffectFilter((prev) => (prev === eff ? "all" : eff))}
            />
          ))}
        </ul>
      ) : viewMode === "grouped" ? (
        /* Mode 2: Grouped by bonus effect */
        <div className="mt-5 space-y-5">
          {groupedByEffect.map((group) => {
            const tone = CATEGORY_TONES[group.category];
            const sampleMeta = getEffectMeta(group.effect);
            return (
              <section
                key={group.effect}
                className="rounded-lg border border-line bg-panel p-4 sm:p-5"
              >
                <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line/70 pb-3">
                  <div className="flex items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="size-3 shrink-0 rounded-full"
                      style={{ backgroundColor: tone.dot }}
                    />
                    <h3 className="font-display text-lg font-bold text-fg">{group.label}</h3>
                    <span className="rounded bg-raised px-2 py-0.5 text-xs text-dim tabular-nums">
                      {group.entries.length}{" "}
                      {group.entries.length === 1 ? "opción" : "opciones"}
                    </span>
                  </div>
                  <p className="text-xs text-dim">
                    {sampleMeta.formatFull(group.entries[0]?.bonuses[0]?.power ?? 10)}
                  </p>
                </header>

                <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {group.entries.map((entry) => {
                    const matchedBonus =
                      entry.bonuses.find((b) => b.effect === group.effect) ?? entry.bonuses[0];
                    return (
                      <li
                        key={`${group.effect}-${entry.id}`}
                        className="flex items-center justify-between gap-3 rounded-md border border-line bg-ink/60 px-3 py-2.5"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <MonsterAvatar entry={entry} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-fg">
                              {entry.monster ? entry.monster.name : entry.titleName}
                            </p>
                            <p className="truncate text-xs text-dim tabular-nums">
                              {entry.monster
                                ? `${formatNumber(entry.monster.maxHealth)} HP · ${formatNumber(entry.requiredKills ?? 8801)} bajas`
                                : entry.acquisitionType === "completeBestiary"
                                  ? "89 monstruos a 5★"
                                  : "Título especial"}
                            </p>
                          </div>
                        </div>
                        {matchedBonus && (
                          <span
                            className={`shrink-0 rounded-md border px-2 py-1 font-display text-xs font-bold whitespace-nowrap tabular-nums ${tone.badge}`}
                          >
                            {sampleMeta.formatShort(matchedBonus.power)}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        /* Mode 3: Dense comparison table */
        <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-panel">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">
              Tabla de monstruos, requisitos de bajas, títulos y bonificaciones
            </caption>
            <thead>
              <tr className="text-left text-xs text-dim uppercase">
                <th scope="col" className={`${thBase} pl-4`}>
                  Monstruo / Origen
                </th>
                <th scope="col" className={`${thBase} text-right`}>
                  HP · EXP
                </th>
                <th scope="col" className={`${thBase} text-right`}>
                  Requisito 5★
                </th>
                <th scope="col" className={thBase}>
                  Título
                </th>
                <th scope="col" className={thBase}>
                  Bonificación
                </th>
                <th scope="col" className={`${thBase} hidden pr-4 lg:table-cell`}>
                  Efecto detallado
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/60">
              {filtered.map((entry) => {
                const firstBonus = entry.bonuses[0];
                const detailed = entry.bonuses
                  .map((b) => getEffectMeta(b.effect).formatFull(b.power))
                  .join(" ");
                return (
                  <tr key={entry.id} className="transition-colors hover:bg-raised/40">
                    <td className="py-2.5 pr-3 pl-4">
                      <div className="flex items-center gap-2.5">
                        <MonsterAvatar entry={entry} size="sm" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-semibold text-fg">
                              {entry.monster ? entry.monster.name : entry.titleName}
                            </span>
                            <TargetBadge entry={entry} />
                          </div>
                          {!entry.monster && (
                            <span className="block text-xs text-dim">
                              {entry.acquisitionType === "completeBestiary"
                                ? "Completar todo el bestiario"
                                : "Título especial"}
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap text-dim tabular-nums">
                      {entry.monster ? (
                        <>
                          <span className="text-fg">
                            {formatNumber(entry.monster.maxHealth)} HP
                          </span>
                          <span className="block text-xs">
                            {formatNumber(entry.monster.experience)} EXP
                          </span>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap text-dim tabular-nums">
                      {entry.acquisitionType === "completeBestiary"
                        ? "89 monstruos (5★)"
                        : entry.requiredKills != null
                          ? `${formatNumber(entry.requiredKills)} bajas`
                          : "Especial"}
                    </td>
                    <td className="px-3 py-2.5">
                      <a
                        href={`https://grindhero.online/es/wiki/titles/${entry.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-fg underline decoration-dim/40 underline-offset-4 hover:text-gold"
                      >
                        {entry.titleName}
                      </a>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {entry.bonuses.map((b) => (
                          <BonusPill
                            key={b.effect}
                            bonus={b}
                            onClick={() =>
                              setEffectFilter((prev) => (prev === b.effect ? "all" : b.effect))
                            }
                          />
                        ))}
                      </div>
                    </td>
                    <td className="hidden py-2.5 pr-4 pl-3 text-xs text-dim lg:table-cell">
                      {firstBonus ? detailed : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function CompactTitleCard({
  entry,
  onFilterEffect,
}: {
  entry: TitleEntry;
  onFilterEffect: (effect: string) => void;
}) {
  const cat = primaryCategory(entry);
  const tone = CATEGORY_TONES[cat];
  const fullEffects = entry.bonuses
    .map((b) => getEffectMeta(b.effect).formatFull(b.power))
    .join(" · ");

  return (
    <li className="flex min-w-0 flex-col justify-between rounded-lg border border-line bg-panel px-3.5 py-3 transition-colors hover:border-dim/50">
      <div className="flex flex-wrap items-start justify-between gap-2.5 sm:flex-nowrap sm:gap-3">
        {/* Left: Monster icon + Monster name + Title name */}
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <MonsterAvatar entry={entry} size="md" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate font-display text-base font-bold text-fg">
                {entry.monster ? entry.monster.name : entry.titleName}
              </span>
              <TargetBadge entry={entry} />
            </div>
            <p className="mt-0.5 truncate text-xs text-dim">
              Título:{" "}
              <a
                href={`https://grindhero.online/es/wiki/titles/${entry.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-fg/90 underline decoration-dim/40 underline-offset-2 hover:text-gold"
              >
                {entry.titleName}
              </a>
            </p>
            <p className="mt-0.5 text-xs text-dim tabular-nums">
              {entry.monster ? (
                <>
                  {formatNumber(entry.monster.maxHealth)} HP ·{" "}
                  {formatNumber(entry.monster.experience)} EXP ·{" "}
                  <span className="text-fg/80">
                    {formatNumber(entry.requiredKills ?? 8801)} bajas (5★)
                  </span>
                </>
              ) : entry.acquisitionType === "completeBestiary" ? (
                "Requisito: alcanzar 5★ en los 89 monstruos del bestiario"
              ) : (
                "Título especial de cuenta"
              )}
            </p>
          </div>
        </div>

        {/* Right: Prominent color-coded bonus badge(s) */}
        <div className="flex min-w-0 flex-wrap gap-1 sm:shrink-0 sm:flex-col sm:items-end">
          {entry.bonuses.map((b) => (
            <BonusPill
              key={b.effect}
              bonus={b}
              onClick={() => onFilterEffect(b.effect)}
            />
          ))}
        </div>
      </div>

      {/* Bottom strip: exact Spanish effect text */}
      <p
        className="mt-2 border-t border-line/60 pt-2 text-xs text-pretty text-dim"
        style={{ borderLeftColor: tone.dot }}
      >
        {fullEffects}
      </p>
    </li>
  );
}

function BonusPill({
  bonus,
  onClick,
}: {
  bonus: TitleBonus;
  onClick?: () => void;
}) {
  const meta = getEffectMeta(bonus.effect);
  const tone = CATEGORY_TONES[meta.category];
  return (
    <button
      type="button"
      onClick={onClick}
      title={`Filtrar por: ${meta.label}`}
      className={`inline-flex min-h-7 items-center rounded-md border px-2.5 py-0.5 font-display text-xs font-bold whitespace-nowrap transition-opacity hover:opacity-90 tabular-nums sm:text-sm ${tone.badge}`}
    >
      {meta.formatShort(bonus.power)}
    </button>
  );
}

function TargetBadge({ entry }: { entry: TitleEntry }) {
  const kind = targetKindOf(entry);
  if (kind === "boss") {
    return (
      <span className="shrink-0 rounded bg-loss/20 px-1.5 py-0.5 font-display text-[11px] font-semibold text-loss">
        Jefe · 5 bajas
      </span>
    );
  }
  if (kind === "miniboss") {
    return (
      <span className="shrink-0 rounded bg-gold/20 px-1.5 py-0.5 font-display text-[11px] font-semibold text-gold">
        Mini-Jefe · 50 bajas
      </span>
    );
  }
  if (kind === "special") {
    return (
      <span className="shrink-0 rounded bg-[#c084fc]/20 px-1.5 py-0.5 font-display text-[11px] font-semibold text-[#d8b4fe]">
        {entry.acquisitionType === "completeBestiary" ? "89 monstruos" : "Especial"}
      </span>
    );
  }
  return null;
}

function MonsterAvatar({
  entry,
  size,
}: {
  entry: TitleEntry;
  size: "sm" | "md";
}) {
  const box = size === "sm" ? "size-9" : "size-11";
  if (!entry.monster) {
    return (
      <span
        aria-hidden="true"
        className={`grid ${box} shrink-0 place-items-center rounded-md border border-gold/40 bg-gold/10 font-display text-sm font-bold text-gold`}
      >
        ★
      </span>
    );
  }

  return (
    <span
      className={`grid ${box} shrink-0 place-items-center overflow-hidden rounded-md border border-line bg-ink p-1`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`https://grindhero.online/game-data/${entry.monster.avatar}`}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        width={36}
        height={36}
        className="size-full object-contain [image-rendering:pixelated]"
      />
    </span>
  );
}
