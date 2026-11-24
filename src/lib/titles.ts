import { GAME_ORIGIN } from "@/lib/grindhero";
import fallbackData from "@/lib/titles-fallback.json";

export type BonusCategory = "exp_loot" | "attack" | "defense" | "sustain" | "utility";

export type TitleBonus = {
  effect: string;
  power: number;
  scope: string;
};

export type TitleMonster = {
  id: number;
  name: string;
  avatar: string;
  category: string;
  experience: number;
  maxHealth: number;
  defense: number;
  armor: number;
  speed: number;
  isBoss: boolean;
};

export type TitleEntry = {
  id: number;
  titleName: string;
  description: string;
  acquisitionType: "monsterBestiary" | "completeBestiary" | "unknown";
  requirementsCount: number;
  requiredStars: number | null;
  requiredKills: number | null;
  monster: TitleMonster | null;
  bonuses: TitleBonus[];
};

export type TitlesResponse = {
  syncedAt: string;
  source: "live" | "cached";
  titles: TitleEntry[];
};

export type EffectMeta = {
  category: BonusCategory;
  /** Short name for dropdowns and grouping headers. */
  label: string;
  /** Compact pill text, e.g. "+8% EXP" or "−7% Cooldown hab." */
  formatShort: (power: number) => string;
  /** Full official Spanish description from the game's wiki. */
  formatFull: (power: number) => string;
};

const numEs = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 });
const fmt = (n: number) => numEs.format(n);

export const BONUS_CATEGORY_LABELS: Record<BonusCategory, string> = {
  exp_loot: "EXP y Botín",
  attack: "Ataque y Crítico",
  defense: "Defensa y Mitigación",
  sustain: "Robo y Curación",
  utility: "Enfriamiento y Utilidad",
};

export const EFFECT_META: Record<string, EffectMeta> = {
  // EXP y Botín
  Experience: {
    category: "exp_loot",
    label: "Experiencia de monstruos",
    formatShort: (p) => `+${fmt(p)}% EXP`,
    formatFull: (p) => `+${fmt(p)}% de experiencia obtenida de monstruos.`,
  },
  LootChance: {
    category: "exp_loot",
    label: "Probabilidad de botín",
    formatShort: (p) => `+${fmt(p)}% Botín`,
    formatFull: (p) =>
      `+${fmt(p)}% relativo a la probabilidad del botín propio de monstruos; excluye monedas y botín global o de eventos.`,
  },

  // Ataque y Crítico
  PhysicalDamage: {
    category: "attack",
    label: "Daño físico",
    formatShort: (p) => `+${fmt(p)}% Daño físico`,
    formatFull: (p) => `+${fmt(p)}% de daño físico infligido.`,
  },
  MagicDamage: {
    category: "attack",
    label: "Daño mágico",
    formatShort: (p) => `+${fmt(p)}% Daño mágico`,
    formatFull: (p) => `+${fmt(p)}% de daño mágico infligido.`,
  },
  FinalDamage: {
    category: "attack",
    label: "Daño final",
    formatShort: (p) => `+${fmt(p)}% Daño final`,
    formatFull: (p) => `+${fmt(p)}% de daño final infligido.`,
  },
  CriticalChance: {
    category: "attack",
    label: "Probabilidad crítica",
    formatShort: (p) => `+${fmt(p)}% Prob. crítico`,
    formatFull: (p) => `+${fmt(p)}% relativo a la probabilidad de golpe crítico.`,
  },
  CriticalDamage: {
    category: "attack",
    label: "Daño crítico",
    formatShort: (p) => `+${fmt(p)}% Daño crítico`,
    formatFull: (p) => `+${fmt(p)}% sobre la parte adicional del daño crítico infligido.`,
  },
  DefenseBreak: {
    category: "attack",
    label: "Ignorar defensa y armadura",
    formatShort: (p) => `Ignora ${fmt(p)}% defensa`,
    formatFull: (p) => `Ignora el ${fmt(p)}% de la mitigación restante de defensa y armadura.`,
  },
  ConditionDamage: {
    category: "attack",
    label: "Daño por condiciones (DoT)",
    formatShort: (p) => `+${fmt(p)}% Daño condición`,
    formatFull: (p) => `+${fmt(p)}% de daño periódico infligido por condiciones.`,
  },
  DebuffDuration: {
    category: "attack",
    label: "Duración de debuffs aplicados",
    formatShort: (p) => `+${fmt(p)}% Duración debuff`,
    formatFull: (p) => `+${fmt(p)}% de duración de las condiciones negativas aplicadas.`,
  },
  SummonDamage: {
    category: "attack",
    label: "Daño de invocaciones",
    formatShort: (p) => `+${fmt(p)}% Daño invocación`,
    formatFull: (p) => `+${fmt(p)}% de daño infligido por invocaciones; excluye mascotas.`,
  },

  // Defensa y Mitigación
  PhysicalReduction: {
    category: "defense",
    label: "Reducción de daño físico",
    formatShort: (p) => `−${fmt(p)}% Daño físico rec.`,
    formatFull: (p) => `−${fmt(p)}% de daño físico recibido.`,
  },
  MagicReduction: {
    category: "defense",
    label: "Reducción de daño mágico",
    formatShort: (p) => `−${fmt(p)}% Daño mágico rec.`,
    formatFull: (p) => `−${fmt(p)}% de daño mágico recibido.`,
  },
  FinalReduction: {
    category: "defense",
    label: "Reducción de daño final",
    formatShort: (p) => `−${fmt(p)}% Daño final rec.`,
    formatFull: (p) => `−${fmt(p)}% de daño final recibido.`,
  },
  CriticalReduction: {
    category: "defense",
    label: "Reducción de daño crítico",
    formatShort: (p) => `−${fmt(p)}% Crítico rec.`,
    formatFull: (p) => `−${fmt(p)}% en la parte adicional del daño crítico recibido.`,
  },
  ConditionReduction: {
    category: "defense",
    label: "Reducción por condiciones",
    formatShort: (p) => `−${fmt(p)}% Condición rec.`,
    formatFull: (p) => `−${fmt(p)}% de daño periódico recibido de condiciones.`,
  },
  DebuffDurationReduction: {
    category: "defense",
    label: "Menor duración de debuffs",
    formatShort: (p) => `−${fmt(p)}% Duración debuff rec.`,
    formatFull: (p) => `−${fmt(p)}% de duración de las condiciones negativas recibidas.`,
  },
  BlockChance: {
    category: "defense",
    label: "Probabilidad de bloqueo",
    formatShort: (p) => `+${fmt(p)}% Bloqueo`,
    formatFull: (p) => `+${fmt(p)}% relativo a la probabilidad de bloqueo.`,
  },
  DodgeChance: {
    category: "defense",
    label: "Probabilidad de esquivar",
    formatShort: (p) => `+${fmt(p)}% Esquivar`,
    formatFull: (p) => `+${fmt(p)}% relativo a la probabilidad de esquivar.`,
  },
  Reflection: {
    category: "defense",
    label: "Reflejo de daño",
    formatShort: (p) => `+${fmt(p)}% Reflejo`,
    formatFull: (p) => `+${fmt(p)}% sobre el reflejo de daño existente; no lo concede por sí solo.`,
  },
  SummonReduction: {
    category: "defense",
    label: "Reducción en invocaciones",
    formatShort: (p) => `−${fmt(p)}% Daño a invocación`,
    formatFull: (p) => `−${fmt(p)}% de daño recibido por invocaciones; excluye mascotas.`,
  },

  // Sustain (Robo y Curación)
  LifeLeech: {
    category: "sustain",
    label: "Robo de vida",
    formatShort: (p) => `+${fmt(p)}% Robo de vida`,
    formatFull: (p) => `+${fmt(p)}% sobre el robo de vida existente; no lo concede por sí solo.`,
  },
  ManaLeech: {
    category: "sustain",
    label: "Robo de maná",
    formatShort: (p) => `+${fmt(p)}% Robo de maná`,
    formatFull: (p) => `+${fmt(p)}% sobre el robo de maná existente; no lo concede por sí solo.`,
  },
  StaminaLeech: {
    category: "sustain",
    label: "Robo de aguante",
    formatShort: (p) => `+${fmt(p)}% Robo aguante`,
    formatFull: (p) => `+${fmt(p)}% sobre el robo de aguante existente; no lo concede por sí solo.`,
  },
  HealthPotion: {
    category: "sustain",
    label: "Curación con pociones de HP",
    formatShort: (p) => `+${fmt(p)}% Poción HP`,
    formatFull: (p) => `+${fmt(p)}% de HP recuperados con pociones.`,
  },
  ManaPotion: {
    category: "sustain",
    label: "Maná con pociones",
    formatShort: (p) => `+${fmt(p)}% Poción maná`,
    formatFull: (p) => `+${fmt(p)}% de maná recuperado con pociones.`,
  },
  StaminaPotion: {
    category: "sustain",
    label: "Aguante con pociones",
    formatShort: (p) => `+${fmt(p)}% Poción aguante`,
    formatFull: (p) => `+${fmt(p)}% de aguante recuperado con pociones.`,
  },
  HealthRegeneration: {
    category: "sustain",
    label: "Regeneración de HP",
    formatShort: (p) => `+${fmt(p)}% Regen. HP`,
    formatFull: (p) => `+${fmt(p)}% de frecuencia de regeneración natural de HP.`,
  },
  ManaRegeneration: {
    category: "sustain",
    label: "Regeneración de maná",
    formatShort: (p) => `+${fmt(p)}% Regen. maná`,
    formatFull: (p) => `+${fmt(p)}% de frecuencia de regeneración natural de maná.`,
  },
  StaminaRegeneration: {
    category: "sustain",
    label: "Regeneración de aguante",
    formatShort: (p) => `+${fmt(p)}% Regen. aguante`,
    formatFull: (p) => `+${fmt(p)}% de frecuencia de regeneración natural de aguante.`,
  },

  // Enfriamiento y Utilidad
  AbilityCooldown: {
    category: "utility",
    label: "Enfriamiento de habilidades",
    formatShort: (p) => `−${fmt(p)}% Cooldown hab.`,
    formatFull: (p) =>
      `−${fmt(p)}% de tiempo de reutilización normal de habilidades, respetando los límites existentes.`,
  },
  ItemGroupCooldown: {
    category: "utility",
    label: "Enfriamiento global de objetos",
    formatShort: (p) => `−${fmt(p)}% Cooldown obj.`,
    formatFull: (p) =>
      `−${fmt(p)}% de tiempo de reutilización global de objetos; no reduce el individual.`,
  },
  SelfBuffDuration: {
    category: "utility",
    label: "Duración de mejoras propias",
    formatShort: (p) => `+${fmt(p)}% Duración buff`,
    formatFull: (p) => `+${fmt(p)}% de duración de mejoras de habilidades aplicadas a ti mismo.`,
  },
  ProvokeIncrease: {
    category: "utility",
    label: "Aumentar provocación",
    formatShort: (p) => `+${fmt(p)}% Provocar`,
    formatFull: (p) => `+${fmt(p)}% relativo a la probabilidad de provocar monstruos.`,
  },
  ProvokeReduction: {
    category: "utility",
    label: "Reducir provocación",
    formatShort: (p) => `−${fmt(p)}% Provocar`,
    formatFull: (p) => `−${fmt(p)}% relativo a la probabilidad de provocar monstruos.`,
  },
  CraftQuantity: {
    category: "utility",
    label: "Cantidad fabricada",
    formatShort: (p) => `+${fmt(p)}% Fabricación`,
    formatFull: (p) =>
      `+${fmt(p)}% de objetos producidos por habilidades; bonificación redondeada hacia abajo por operación.`,
  },
  EnchantmentSuccess: {
    category: "utility",
    label: "Éxito de encantamiento",
    formatShort: (p) => `+${fmt(p)}% Éxito encant.`,
    formatFull: (p) =>
      `+${fmt(p)}% relativo a la probabilidad de éxito de encantamientos, hasta un máximo del 100%.`,
  },
  UpgradeCost: {
    category: "utility",
    label: "Coste de mejora en monedas",
    formatShort: (p) => `−${fmt(p)}% Coste mejora`,
    formatFull: (p) => `−${fmt(p)}% de coste en monedas de las mejoras; no reduce materiales.`,
  },
  EnchantmentRemovalCost: {
    category: "utility",
    label: "Coste de quitar encantamientos",
    formatShort: (p) => `−${fmt(p)}% Quitar encant.`,
    formatFull: (p) =>
      `−${fmt(p)}% de coste en gemas para retirar encantamientos; coste redondeado hacia arriba.`,
  },
};

export function getEffectMeta(effect: string): EffectMeta {
  return (
    EFFECT_META[effect] ?? {
      category: "utility",
      label: effect,
      formatShort: (p) => `+${fmt(p)}% ${effect}`,
      formatFull: (p) => `+${fmt(p)}% ${effect}`,
    }
  );
}

const CACHE_TTL_MS = 6 * 3_600_000; // 6 hours

const globalForTitles = globalThis as typeof globalThis & {
  __grindHeroTitlesCache?: {
    syncedAt: string;
    expiresAt: number;
    titles: TitleEntry[];
  };
};

type RawTranslation = { locale?: string; name?: string };

function pickEs(translations: unknown): string {
  if (!Array.isArray(translations)) return "";
  const list = translations as RawTranslation[];
  const es = list.find((t) => t.locale === "es")?.name;
  const en = list.find((t) => t.locale === "en")?.name;
  const first = list[0]?.name ?? "";
  return (es || en || first).replace(/<\/?color[^>]*>/gi, "").trim();
}

function parseCatalog(raw: unknown): TitleEntry[] | null {
  if (!raw || typeof raw !== "object") return null;
  const catalog = raw as { monsters?: unknown[]; titles?: unknown[] };
  if (!Array.isArray(catalog.titles) || !Array.isArray(catalog.monsters)) return null;

  const monstersById = new Map<number, Record<string, unknown>>();
  for (const m of catalog.monsters) {
    if (m && typeof m === "object") {
      const rec = m as Record<string, unknown>;
      const id = Number(rec.id);
      if (Number.isInteger(id)) monstersById.set(id, rec);
    }
  }

  const out: TitleEntry[] = [];
  for (const item of catalog.titles) {
    if (!item || typeof item !== "object") continue;
    const t = item as Record<string, unknown>;
    const id = Number(t.id);
    if (!Number.isInteger(id)) continue;

    const acq =
      t.acquisition && typeof t.acquisition === "object"
        ? (t.acquisition as { type?: string; requirements?: Array<Record<string, unknown>> })
        : {};
    const reqs = Array.isArray(acq.requirements) ? acq.requirements : [];
    const singleReq = reqs.length === 1 ? reqs[0] : null;
    const rawMonster = singleReq ? monstersById.get(Number(singleReq.monsterId)) : null;

    const rawBonuses = Array.isArray(t.bonuses) ? t.bonuses : [];
    const bonuses: TitleBonus[] = rawBonuses
      .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === "object"))
      .map((b) => ({
        effect: String(b.effect ?? ""),
        power: Number(b.power ?? 0),
        scope: String(b.scope ?? "General"),
      }))
      .filter((b) => b.effect && b.power > 0);

    const acqType =
      acq.type === "monsterBestiary" || acq.type === "completeBestiary" ? acq.type : "unknown";

    const maxKills = reqs.reduce((acc, r) => Math.max(acc, Number(r.requiredKills ?? 0)), 0);

    out.push({
      id,
      titleName: pickEs(t.translations) || `Título #${id}`,
      description: pickEs(t.descriptionTranslations),
      acquisitionType: acqType,
      requirementsCount: reqs.length,
      requiredStars: singleReq
        ? Number(singleReq.requiredStars ?? 5)
        : reqs[0]
          ? Number(reqs[0].requiredStars ?? 5)
          : null,
      requiredKills: singleReq
        ? Number(singleReq.requiredKills ?? 0)
        : reqs.length > 1
          ? maxKills
          : null,
      monster: rawMonster
        ? {
            id: Number(rawMonster.id),
            name: pickEs(rawMonster.translations) || `Monstruo #${rawMonster.id}`,
            avatar: String(
              rawMonster.avatar || rawMonster.icon || `icons/monsters/${rawMonster.id}.png`,
            ),
            category: String(rawMonster.category || "Normal"),
            experience: Number(rawMonster.experience ?? 0),
            maxHealth: Number(rawMonster.maxHealth ?? 0),
            defense: Number(rawMonster.defense ?? 0),
            armor: Number(rawMonster.armor ?? 0),
            speed: Number(rawMonster.speed ?? 0),
            isBoss: Boolean(rawMonster.isBoss),
          }
        : null,
      bonuses,
    });
  }

  return out.length > 0 ? out : null;
}

export async function getTitlesCatalog(): Promise<TitlesResponse> {
  const cached = globalForTitles.__grindHeroTitlesCache;
  if (cached && Date.now() < cached.expiresAt) {
    return {
      syncedAt: cached.syncedAt,
      source: "live",
      titles: cached.titles,
    };
  }

  try {
    const res = await fetch(`${GAME_ORIGIN}/game-data/catalog.json`, {
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; GrindHeroExpTracker/1.0)",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });

    if (res.ok) {
      const json = (await res.json()) as unknown;
      const parsed = parseCatalog(json);
      if (parsed) {
        const syncedAt = new Date().toISOString();
        globalForTitles.__grindHeroTitlesCache = {
          syncedAt,
          expiresAt: Date.now() + CACHE_TTL_MS,
          titles: parsed,
        };
        return {
          syncedAt,
          source: "live",
          titles: parsed,
        };
      }
    }
  } catch {
    // Fall back to the pre-bundled catalog snapshot below.
  }

  return {
    syncedAt: new Date().toISOString(),
    source: "cached",
    titles: fallbackData as TitleEntry[],
  };
}
