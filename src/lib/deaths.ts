import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getAllPlayersScheduleMap, type PlayScheduleBrief } from "@/lib/stats";

export type DeathsWindow = "24h" | "7d" | "30d" | "all";

const WINDOW_HOURS: Record<Exclude<DeathsWindow, "all">, number> = {
  "24h": 24,
  "7d": 24 * 7,
  "30d": 24 * 30,
};

export function resolveDeathsWindow(raw: string | null | undefined): DeathsWindow {
  if (raw === "24h" || raw === "7d" || raw === "30d" || raw === "all") return raw;
  return "7d";
}

export type DeathEventRow = {
  id: number;
  occurredAt: string;
  playerId: number;
  playerName: string;
  classId: number;
  currentLevel: number;
  rank: number | null;
  guildId: number | null;
  guildName: string | null;
  expBefore: number;
  expAfter: number;
  expLost: number;
  pctLost: number;
  levelBefore: number;
  levelAfter: number;
  levelsLost: number;
  schedule: PlayScheduleBrief | null;
};

export type PlayerDeathRankRow = {
  id: number;
  name: string;
  classId: number;
  level: number;
  exp: number;
  rank: number | null;
  lastSeenAt: string | null;
  guildId: number | null;
  guildName: string | null;
  deaths: number;
  totalExpLost: number;
  totalLevelsLost: number;
  maxSingleLoss: number;
  lastDeathAt: string;
  schedule: PlayScheduleBrief | null;
};

export type GuildDeathRankRow = {
  guildId: number | null;
  guildName: string;
  deaths: number;
  playersAffected: number;
  totalExpLost: number;
  totalLevelsLost: number;
  avgExpLost: number;
  lastDeathAt: string;
  topVictim: {
    id: number;
    name: string;
    deaths: number;
    expLost: number;
  } | null;
};

export type DeathsReport = {
  window: DeathsWindow;
  since: string | null;
  timeZone: string;
  generatedAt: string;
  kpis: {
    totalDeaths: number;
    distinctPlayers: number;
    totalExpLost: number;
    totalLevelsLost: number;
    biggestHit: {
      playerId: number;
      playerName: string;
      guildName: string | null;
      expLost: number;
      levelsLost: number;
      occurredAt: string;
    } | null;
    topDyingPlayer: {
      playerId: number;
      playerName: string;
      guildName: string | null;
      deaths: number;
      totalExpLost: number;
    } | null;
    topDyingGuild: {
      guildId: number | null;
      guildName: string;
      deaths: number;
      totalExpLost: number;
      playersAffected: number;
    } | null;
  };
  guilds: GuildDeathRankRow[];
  players: PlayerDeathRankRow[];
  recentDeaths: DeathEventRow[];
};

const toIso = (value: unknown): string | null => {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

const toNum = (value: unknown): number | null => (value == null ? null : Number(value));

export async function getDeathsReport(
  windowKey: DeathsWindow,
  timeZone: string,
): Promise<DeathsReport> {
  const sinceDate =
    windowKey === "all"
      ? null
      : new Date(Date.now() - WINDOW_HOURS[windowKey] * 3_600_000);

  const timeFilter = sinceDate
    ? sql`AND d.captured_at >= ${sinceDate}`
    : sql``;

  const [deathRows, scheduleMap] = await Promise.all([
    db.execute(sql`
      WITH diffs AS (
        SELECT
          s.id,
          s.player_id,
          s.experience AS exp_after,
          lag(s.experience) OVER (PARTITION BY s.player_id ORDER BY s.captured_at ASC, s.id ASC) AS exp_before,
          s.level AS lvl_after,
          lag(s.level) OVER (PARTITION BY s.player_id ORDER BY s.captured_at ASC, s.id ASC) AS lvl_before,
          s.captured_at
        FROM snapshots s
      ),
      guild_lookup AS (
        SELECT DISTINCT ON (player_id)
          player_id,
          guild_id,
          guild_name
        FROM (
          SELECT
            pgs.player_id,
            pgs.current_guild_id AS guild_id,
            pgs.current_guild_name AS guild_name,
            1 AS prio
          FROM player_guild_state pgs
          WHERE pgs.current_guild_id IS NOT NULL
          UNION ALL
          SELECT
            gm.player_id,
            gm.guild_id,
            g.name AS guild_name,
            2 AS prio
          FROM guild_members gm
          JOIN guilds g ON g.guild_id = gm.guild_id
        ) sub
        ORDER BY player_id, prio ASC
      )
      SELECT
        d.id,
        d.player_id,
        d.exp_before,
        d.exp_after,
        (d.exp_before - d.exp_after) AS exp_lost,
        d.lvl_before,
        d.lvl_after,
        GREATEST(0, d.lvl_before - d.lvl_after) AS lvls_lost,
        d.captured_at,
        p.name AS player_name,
        p.class_id,
        p.level AS current_level,
        p.experience AS current_exp,
        p.rank,
        p.last_seen_at,
        gl.guild_id,
        gl.guild_name
      FROM diffs d
      JOIN players p ON p.player_id = d.player_id
      LEFT JOIN guild_lookup gl ON gl.player_id = d.player_id
      WHERE d.exp_before IS NOT NULL
        AND d.exp_after < d.exp_before
        ${timeFilter}
      ORDER BY d.captured_at DESC, d.id DESC
    `),
    getAllPlayersScheduleMap(timeZone),
  ]);

  const nowIso = new Date().toISOString();

  const events: DeathEventRow[] = deathRows.rows.map((r) => {
    const playerId = Number(r.player_id);
    const expBefore = Number(r.exp_before);
    const expAfter = Number(r.exp_after);
    const expLost = Math.max(0, Number(r.exp_lost));
    const pctLost = expBefore > 0 ? Number(((expLost / expBefore) * 100).toFixed(2)) : 0;

    return {
      id: Number(r.id),
      occurredAt: toIso(r.captured_at) ?? nowIso,
      playerId,
      playerName: String(r.player_name),
      classId: Number(r.class_id ?? 0),
      currentLevel: Number(r.current_level ?? r.lvl_after ?? 1),
      rank: toNum(r.rank),
      guildId: toNum(r.guild_id),
      guildName: r.guild_name ? String(r.guild_name) : null,
      expBefore,
      expAfter,
      expLost,
      pctLost,
      levelBefore: Number(r.lvl_before ?? 1),
      levelAfter: Number(r.lvl_after ?? 1),
      levelsLost: Math.max(0, Number(r.lvls_lost ?? 0)),
      schedule: scheduleMap.get(playerId) ?? null,
    };
  });

  // Aggregate per player
  const playerMap = new Map<
    number,
    PlayerDeathRankRow & { currentExp: number; lastSeenAt: string | null }
  >();

  for (const r of deathRows.rows) {
    const id = Number(r.player_id);
    const expLost = Math.max(0, Number(r.exp_lost));
    const lvlsLost = Math.max(0, Number(r.lvls_lost ?? 0));
    const occurredAt = toIso(r.captured_at) ?? nowIso;

    let entry = playerMap.get(id);
    if (!entry) {
      entry = {
        id,
        name: String(r.player_name),
        classId: Number(r.class_id ?? 0),
        level: Number(r.current_level ?? r.lvl_after ?? 1),
        exp: Number(r.current_exp ?? r.exp_after ?? 0),
        currentExp: Number(r.current_exp ?? r.exp_after ?? 0),
        rank: toNum(r.rank),
        lastSeenAt: toIso(r.last_seen_at),
        guildId: toNum(r.guild_id),
        guildName: r.guild_name ? String(r.guild_name) : null,
        deaths: 0,
        totalExpLost: 0,
        totalLevelsLost: 0,
        maxSingleLoss: 0,
        lastDeathAt: occurredAt,
        schedule: scheduleMap.get(id) ?? null,
      };
      playerMap.set(id, entry);
    }

    entry.deaths++;
    entry.totalExpLost += expLost;
    entry.totalLevelsLost += lvlsLost;
    if (expLost > entry.maxSingleLoss) entry.maxSingleLoss = expLost;
    if (Date.parse(occurredAt) > Date.parse(entry.lastDeathAt)) {
      entry.lastDeathAt = occurredAt;
    }
  }

  const players: PlayerDeathRankRow[] = [...playerMap.values()].sort(
    (a, b) =>
      b.deaths - a.deaths ||
      b.totalExpLost - a.totalExpLost ||
      b.totalLevelsLost - a.totalLevelsLost ||
      a.id - b.id,
  );

  // Aggregate per guild (including "Sin gremio" as guildId = null)
  type GuildAcc = {
    guildId: number | null;
    guildName: string;
    deaths: number;
    playerIds: Set<number>;
    totalExpLost: number;
    totalLevelsLost: number;
    lastDeathAt: string;
    victimMap: Map<number, { id: number; name: string; deaths: number; expLost: number }>;
  };

  const guildMap = new Map<string, GuildAcc>();

  for (const ev of events) {
    const key = ev.guildId != null ? String(ev.guildId) : "none";
    let g = guildMap.get(key);
    if (!g) {
      g = {
        guildId: ev.guildId,
        guildName: ev.guildName ?? "Sin gremio",
        deaths: 0,
        playerIds: new Set(),
        totalExpLost: 0,
        totalLevelsLost: 0,
        lastDeathAt: ev.occurredAt,
        victimMap: new Map(),
      };
      guildMap.set(key, g);
    }

    g.deaths++;
    g.playerIds.add(ev.playerId);
    g.totalExpLost += ev.expLost;
    g.totalLevelsLost += ev.levelsLost;
    if (Date.parse(ev.occurredAt) > Date.parse(g.lastDeathAt)) {
      g.lastDeathAt = ev.occurredAt;
    }

    const v = g.victimMap.get(ev.playerId) ?? {
      id: ev.playerId,
      name: ev.playerName,
      deaths: 0,
      expLost: 0,
    };
    v.deaths++;
    v.expLost += ev.expLost;
    g.victimMap.set(ev.playerId, v);
  }

  const guilds: GuildDeathRankRow[] = [...guildMap.values()]
    .map((g) => {
      const topVictim =
        [...g.victimMap.values()].sort(
          (a, b) => b.deaths - a.deaths || b.expLost - a.expLost,
        )[0] ?? null;
      return {
        guildId: g.guildId,
        guildName: g.guildName,
        deaths: g.deaths,
        playersAffected: g.playerIds.size,
        totalExpLost: g.totalExpLost,
        totalLevelsLost: g.totalLevelsLost,
        avgExpLost: g.deaths > 0 ? Math.round(g.totalExpLost / g.deaths) : 0,
        lastDeathAt: g.lastDeathAt,
        topVictim,
      };
    })
    .sort((a, b) => b.deaths - a.deaths || b.totalExpLost - a.totalExpLost);

  // KPIs
  const totalDeaths = events.length;
  const distinctPlayers = players.length;
  const totalExpLost = events.reduce((acc, e) => acc + e.expLost, 0);
  const totalLevelsLost = events.reduce((acc, e) => acc + e.levelsLost, 0);

  const biggestEvent =
    [...events].sort((a, b) => b.expLost - a.expLost)[0] ?? null;

  const topPlayer = players[0] ?? null;

  // For the "Gremio con más bajas" KPI, prefer actual guilds (guildId != null) first
  const namedGuilds = guilds.filter((g) => g.guildId != null);
  const topGuild = namedGuilds[0] ?? guilds[0] ?? null;

  return {
    window: windowKey,
    since: sinceDate ? sinceDate.toISOString() : null,
    timeZone,
    generatedAt: nowIso,
    kpis: {
      totalDeaths,
      distinctPlayers,
      totalExpLost,
      totalLevelsLost,
      biggestHit: biggestEvent
        ? {
            playerId: biggestEvent.playerId,
            playerName: biggestEvent.playerName,
            guildName: biggestEvent.guildName,
            expLost: biggestEvent.expLost,
            levelsLost: biggestEvent.levelsLost,
            occurredAt: biggestEvent.occurredAt,
          }
        : null,
      topDyingPlayer: topPlayer
        ? {
            playerId: topPlayer.id,
            playerName: topPlayer.name,
            guildName: topPlayer.guildName,
            deaths: topPlayer.deaths,
            totalExpLost: topPlayer.totalExpLost,
          }
        : null,
      topDyingGuild: topGuild
        ? {
            guildId: topGuild.guildId,
            guildName: topGuild.guildName,
            deaths: topGuild.deaths,
            totalExpLost: topGuild.totalExpLost,
            playersAffected: topGuild.playersAffected,
          }
        : null,
    },
    guilds,
    players,
    recentDeaths: events.slice(0, 200),
  };
}
