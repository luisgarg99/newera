import { asc, desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { guilds } from "@/db/schema";
import { DEFAULT_GUILD_ID } from "@/lib/grindhero";
import {
  ensureInitialActivitySeed,
  syncGuildDirectory,
  syncGuildRoster,
} from "@/lib/guilds";
import { runInBackground } from "@/lib/background";
import { getRateReadings } from "@/lib/stats";
import { getSyncState } from "@/lib/sync";

export type ActivityWindow = "24h" | "7d" | "30d";

const WINDOW_HOURS: Record<ActivityWindow, number> = {
  "24h": 24,
  "7d": 24 * 7,
  "30d": 24 * 30,
};

/** Re-verify unchanged guild rosters older than 25 min to catch silent 1-for-1 swaps. */
const STALE_ROSTER_MS = 25 * 60_000;
/** Max stale unchanged guilds to rotate per background cycle once baseline is complete. */
const STALE_BATCH_SIZE = 8;
/** Cooldown for manual "Buscar movimientos ahora" button. */
export const RADAR_MANUAL_COOLDOWN_MS = 90_000;

export type RadarStatus = {
  totalGuilds: number;
  activeGuilds: number;
  scannedGuilds: number;
  scanning: boolean;
  currentGuildName: string | null;
  liveTrackingSince: string | null;
  lastDirectorySyncAt: string | null;
};

export type GuildGrowthRow = {
  id: number;
  name: string;
  leaderName: string | null;
  memberCount: number;
  scanned: boolean;
  entries: number;
  exits: number;
  transfersIn: number;
  transfersOut: number;
  net: number;
  avgEntryLevel: number | null;
  maxEntryLevel: number | null;
  topRecruitName: string | null;
  highLevelEntries: number;
  recruitsDayExp: number;
};

export type TransferRoute = {
  fromGuildId: number;
  fromGuildName: string;
  toGuildId: number;
  toGuildName: string;
  count: number;
  latestAt: string;
  players: Array<{ id: number; name: string; level: number }>;
};

export type GuildMovementEvent = {
  id: number;
  type: "transfer" | "join" | "leave";
  source: "live" | "official_joined_at";
  occurredAt: string;
  detectedAt: string;
  role: number;
  fromGuild: { id: number; name: string } | null;
  toGuild: { id: number; name: string } | null;
  currentGuild: { id: number; name: string } | null;
  player: {
    id: number;
    name: string;
    level: number;
    inRanking: boolean;
    rank: number | null;
    classId: number | null;
    exp: number | null;
    perHour: number | null;
    active: boolean;
    day: number | null;
    week: number | null;
    month: number | null;
    lastSeenAt: string | null;
    trackedSince: string | null;
  };
};

export type GuildActivityReport = {
  window: ActivityWindow;
  windowHours: number;
  since: string;
  timeZone: string;
  generatedAt: string;
  radar: RadarStatus;
  kpis: {
    transfers: number;
    joins: number;
    leaves: number;
    highImpactMoves: number;
    topGrowingGuild: {
      id: number;
      name: string;
      net: number;
      entries: number;
      exits: number;
    } | null;
  };
  guildGrowth: GuildGrowthRow[];
  transferRoutes: TransferRoute[];
  events: GuildMovementEvent[];
};

export type ManualRadarScanResult =
  | { status: "success"; guildsUpdated: number; finishedAt: string }
  | { status: "running" }
  | { status: "skipped"; lastScanAt: string; nextAllowedAt: string };

type RadarRuntime = {
  inFlight: Promise<number> | null;
  currentGuildName: string | null;
  lastManualScanAt: number;
};

const globalForRadar = globalThis as typeof globalThis & {
  __grindHeroRadarRuntime?: RadarRuntime;
};

function runtime(): RadarRuntime {
  if (!globalForRadar.__grindHeroRadarRuntime) {
    globalForRadar.__grindHeroRadarRuntime = {
      inFlight: null,
      currentGuildName: null,
      lastManualScanAt: 0,
    };
  }
  return globalForRadar.__grindHeroRadarRuntime;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const toIso = (value: unknown): string | null => {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

const toNum = (value: unknown): number | null => (value == null ? null : Number(value));

export function resolveActivityWindow(raw: string | null | undefined): ActivityWindow {
  if (raw === "24h" || raw === "7d" || raw === "30d") return raw;
  return "7d";
}

async function waitWhileRankingScanRuns(): Promise<void> {
  let guard = 0;
  while (getSyncState().running && guard++ < 40) {
    await sleep(3_000);
  }
}

/**
 * Crawls guild directory + changed/unscanned/stale rosters.
 * - `"quick"`: high-priority check of `/api/guilds` + immediate sync of every
 *   guild whose memberCount or leader changed (plus selected/unscanned up to 3).
 * - `"background"`: low-priority continuous radar that builds the 100% baseline
 *   of all Endora PvP guilds and rotates stale rosters without slowing EXP/h scans.
 */
export function runGuildRadarSweep(
  mode: "background" | "quick" = "background",
  options?: { deadline?: number },
): Promise<number> {
  const timeLeft = () => !options?.deadline || Date.now() < options.deadline;
  const rt = runtime();
  if (rt.inFlight) return rt.inFlight;

  const priority = mode === "quick" ? "high" : "low";

  const job = (async () => {
    await ensureInitialActivitySeed();
    if (mode === "background") await waitWhileRankingScanRuns();

    rt.currentGuildName = "directorio de gremios";
    const { changedGuildIds } = await syncGuildDirectory({ priority });

    const allGuilds = await db
      .select()
      .from(guilds)
      .orderBy(desc(guilds.memberCount), asc(guilds.guildId));

    const byId = new Map(allGuilds.map((g) => [g.guildId, g]));
    const queue: number[] = [];
    const queued = new Set<number>();
    const enqueue = (id: number) => {
      const row = byId.get(id);
      if (!row || queued.has(id)) return;
      queue.push(id);
      queued.add(id);
    };

    // 1. Always prioritize NEW ERA (#213) if unscanned or changed, and all changed guilds.
    if (changedGuildIds.includes(DEFAULT_GUILD_ID)) enqueue(DEFAULT_GUILD_ID);
    for (const id of changedGuildIds) enqueue(id);

    // 2. Any active guild without an initial roster baseline yet (largest guilds first).
    const unscanned = allGuilds.filter(
      (g) => g.memberCount > 0 && g.membersSyncedAt == null,
    );
    const unscannedLimit = mode === "quick" ? 3 : 24;
    for (const g of unscanned.slice(0, unscannedLimit)) {
      enqueue(g.guildId);
    }

    // 3. In background mode, once baseline is complete, rotate through the oldest
    //    rosters so 1-for-1 swaps (same memberCount) are caught too.
    if (mode === "background" && unscanned.length === 0) {
      const nowMs = Date.now();
      const stale = allGuilds
        .filter(
          (g) =>
            g.memberCount > 0 &&
            g.membersSyncedAt != null &&
            nowMs - g.membersSyncedAt.getTime() >= STALE_ROSTER_MS,
        )
        .sort(
          (a, b) =>
            (a.membersSyncedAt?.getTime() ?? 0) - (b.membersSyncedAt?.getTime() ?? 0),
        );

      for (const g of stale.slice(0, STALE_BATCH_SIZE)) {
        enqueue(g.guildId);
      }
    }

    let updated = 0;
    for (const gid of queue) {
      // Serverless callers pass a deadline to stay within their time limit.
      if (!timeLeft()) break;
      if (mode === "background") await waitWhileRankingScanRuns();
      const gRow = byId.get(gid);
      rt.currentGuildName = gRow?.name ?? `Gremio #${gid}`;
      try {
        await syncGuildRoster(gid, { priority });
        updated++;
      } catch (err) {
        console.warn(`[grindhero] radar no pudo sincronizar gremio #${gid}`, err);
      }
    }

    return updated;
  })()
    .catch((err) => {
      console.warn("[grindhero] barrido de radar de gremios falló", err);
      return 0;
    })
    .finally(() => {
      rt.currentGuildName = null;
      rt.inFlight = null;
    });

  rt.inFlight = job;
  return job;
}

export async function triggerManualRadarScan(): Promise<ManualRadarScanResult> {
  const rt = runtime();
  if (rt.inFlight) return { status: "running" };

  const now = Date.now();
  if (rt.lastManualScanAt > 0 && now - rt.lastManualScanAt < RADAR_MANUAL_COOLDOWN_MS) {
    return {
      status: "skipped",
      lastScanAt: new Date(rt.lastManualScanAt).toISOString(),
      nextAllowedAt: new Date(rt.lastManualScanAt + RADAR_MANUAL_COOLDOWN_MS).toISOString(),
    };
  }

  rt.lastManualScanAt = now;
  const guildsUpdated = await runGuildRadarSweep("quick");
  return {
    status: "success",
    guildsUpdated,
    finishedAt: new Date().toISOString(),
  };
}

export async function getRadarStatus(): Promise<RadarStatus> {
  const rt = runtime();
  const res = await db.execute(sql`
    SELECT
      count(*)::int AS total_guilds,
      count(*) FILTER (WHERE member_count > 0)::int AS active_guilds,
      count(*) FILTER (WHERE member_count > 0 AND members_synced_at IS NOT NULL)::int AS scanned_guilds,
      max(list_synced_at) AS last_dir_sync,
      (SELECT min(captured_at) FROM guild_population_snapshots) AS tracking_since
    FROM guilds
  `);

  const r = res.rows[0] ?? {};
  return {
    totalGuilds: Number(r.total_guilds ?? 0),
    activeGuilds: Number(r.active_guilds ?? 0),
    scannedGuilds: Number(r.scanned_guilds ?? 0),
    scanning: Boolean(rt.inFlight),
    currentGuildName: rt.currentGuildName,
    liveTrackingSince: toIso(r.tracking_since),
    lastDirectorySyncAt: toIso(r.last_dir_sync),
  };
}

export async function getGuildActivityReport(
  windowKey: ActivityWindow,
  timeZone: string,
): Promise<GuildActivityReport> {
  await ensureInitialActivitySeed();

  const windowHours = WINDOW_HOURS[windowKey];
  const sinceDate = new Date(Date.now() - windowHours * 3_600_000);
  const sinceIso = sinceDate.toISOString();
  const tz = sql`${timeZone}::text`;

  const readings = await getRateReadings();
  const windowMs =
    readings.latest && readings.base
      ? Date.parse(readings.latest) - Date.parse(readings.base)
      : 0;
  const hasRateWindow = windowMs > 0;

  const [radar, guildRows, eventRows] = await Promise.all([
    getRadarStatus(),
    db.select().from(guilds).orderBy(desc(guilds.memberCount), asc(guilds.name)),
    db.execute(sql`
      WITH b AS (
        SELECT
          (date_trunc('day',   now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS day_start,
          (date_trunc('week',  now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS week_start,
          (date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS month_start,
          ${readings.base}::timestamptz AS rate_start,
          ${readings.previous}::timestamptz AS previous_reading
      )
      SELECT
        ev.id,
        ev.event_type,
        ev.source,
        ev.player_id,
        ev.player_name,
        ev.player_level,
        ev.from_guild_id,
        ev.from_guild_name,
        ev.to_guild_id,
        ev.to_guild_name,
        ev.role,
        ev.occurred_at,
        ev.detected_at,
        pgs.current_guild_id,
        pgs.current_guild_name,
        p.rank,
        p.name AS ranked_name,
        p.class_id,
        p.level AS ranked_level,
        p.experience,
        p.last_seen_at,
        f.captured_at AS first_at,
        CASE WHEN p.rank IS NOT NULL
          THEN p.experience - COALESCE(h.experience, f.experience, p.experience)
          ELSE NULL END AS rate_gain,
        CASE WHEN p.rank IS NOT NULL
          THEN p.experience - COALESCE(r.experience, f.experience, p.experience)
          ELSE NULL END AS recent_gain,
        CASE WHEN p.rank IS NOT NULL
          THEN p.experience - COALESCE(d.experience, f.experience, p.experience)
          ELSE NULL END AS day_gain,
        CASE WHEN p.rank IS NOT NULL
          THEN p.experience - COALESCE(w.experience, f.experience, p.experience)
          ELSE NULL END AS week_gain,
        CASE WHEN p.rank IS NOT NULL
          THEN p.experience - COALESCE(m.experience, f.experience, p.experience)
          ELSE NULL END AS month_gain
      FROM guild_member_events ev
      CROSS JOIN b
      LEFT JOIN player_guild_state pgs ON pgs.player_id = ev.player_id
      LEFT JOIN players p ON p.player_id = ev.player_id
      LEFT JOIN LATERAL (
        SELECT s.experience, s.captured_at FROM snapshots s
        WHERE p.rank IS NOT NULL AND s.player_id = p.player_id
        ORDER BY s.captured_at ASC LIMIT 1
      ) f ON true
      LEFT JOIN LATERAL (
        SELECT s.experience FROM snapshots s
        WHERE p.rank IS NOT NULL AND s.player_id = p.player_id AND s.captured_at <= b.rate_start
        ORDER BY s.captured_at DESC LIMIT 1
      ) h ON true
      LEFT JOIN LATERAL (
        SELECT s.experience FROM snapshots s
        WHERE p.rank IS NOT NULL AND s.player_id = p.player_id AND s.captured_at <= b.previous_reading
        ORDER BY s.captured_at DESC LIMIT 1
      ) r ON true
      LEFT JOIN LATERAL (
        SELECT s.experience FROM snapshots s
        WHERE p.rank IS NOT NULL AND s.player_id = p.player_id AND s.captured_at <= b.day_start
        ORDER BY s.captured_at DESC LIMIT 1
      ) d ON true
      LEFT JOIN LATERAL (
        SELECT s.experience FROM snapshots s
        WHERE p.rank IS NOT NULL AND s.player_id = p.player_id AND s.captured_at <= b.week_start
        ORDER BY s.captured_at DESC LIMIT 1
      ) w ON true
      LEFT JOIN LATERAL (
        SELECT s.experience FROM snapshots s
        WHERE p.rank IS NOT NULL AND s.player_id = p.player_id AND s.captured_at <= b.month_start
        ORDER BY s.captured_at DESC LIMIT 1
      ) m ON true
      WHERE ev.occurred_at >= ${sinceDate}
      ORDER BY ev.occurred_at DESC, ev.id DESC
    `),
  ]);

  // Kick off background sweep automatically if unscanned guilds still exist.
  if (radar.scannedGuilds < radar.activeGuilds && !radar.scanning) {
    runInBackground(() => runGuildRadarSweep("background"));
  }

  type Acc = {
    entries: number;
    exits: number;
    transfersIn: number;
    transfersOut: number;
    entryLevelSum: number;
    maxEntryLevel: number;
    topRecruitName: string | null;
    highLevelEntries: number;
    recruitsDayExp: number;
    seenRecruits: Set<number>;
  };

  const accByGuild = new Map<number, Acc>();
  const getAcc = (gid: number): Acc => {
    let a = accByGuild.get(gid);
    if (!a) {
      a = {
        entries: 0,
        exits: 0,
        transfersIn: 0,
        transfersOut: 0,
        entryLevelSum: 0,
        maxEntryLevel: 0,
        topRecruitName: null,
        highLevelEntries: 0,
        recruitsDayExp: 0,
        seenRecruits: new Set(),
      };
      accByGuild.set(gid, a);
    }
    return a;
  };

  const routeMap = new Map<
    string,
    {
      fromGuildId: number;
      fromGuildName: string;
      toGuildId: number;
      toGuildName: string;
      count: number;
      latestAt: string;
      players: Array<{ id: number; name: string; level: number }>;
    }
  >();

  let transfers = 0;
  let joins = 0;
  let leaves = 0;
  let highImpactMoves = 0;

  const allEvents: GuildMovementEvent[] = eventRows.rows.map((r) => {
    const rawType = String(r.event_type);
    const type: "transfer" | "join" | "leave" =
      rawType === "transfer" || rawType === "leave" ? rawType : "join";
    const source: "live" | "official_joined_at" =
      r.source === "official_joined_at" ? "official_joined_at" : "live";

    const inRanking = r.rank != null;
    const rank = toNum(r.rank);
    const level = Number(
      inRanking && r.ranked_level != null ? r.ranked_level : r.player_level,
    );
    const name = String(
      inRanking && r.ranked_name ? r.ranked_name : r.player_name,
    );
    const playerId = Number(r.player_id);
    const rateGain = toNum(r.rate_gain);
    const recentGain = toNum(r.recent_gain);
    const dayGain = inRanking ? (toNum(r.day_gain) ?? 0) : null;
    const occurredAt = toIso(r.occurred_at) ?? sinceIso;

    const fromId = toNum(r.from_guild_id);
    const toId = toNum(r.to_guild_id);
    const fromName = r.from_guild_name ? String(r.from_guild_name) : null;
    const toName = r.to_guild_name ? String(r.to_guild_name) : null;

    if (type === "transfer") transfers++;
    else if (type === "join") joins++;
    else leaves++;

    if (level >= 450 || (rank != null && rank <= 250)) {
      highImpactMoves++;
    }

    if ((type === "join" || type === "transfer") && toId != null) {
      const a = getAcc(toId);
      a.entries++;
      if (type === "transfer") a.transfersIn++;
      a.entryLevelSum += level;
      if (level > a.maxEntryLevel) {
        a.maxEntryLevel = level;
        a.topRecruitName = name;
      }
      if (level >= 450) a.highLevelEntries++;
      if (!a.seenRecruits.has(playerId) && dayGain != null && dayGain > 0) {
        a.seenRecruits.add(playerId);
        a.recruitsDayExp += dayGain;
      }
    }

    if ((type === "leave" || type === "transfer") && fromId != null) {
      const a = getAcc(fromId);
      a.exits++;
      if (type === "transfer") a.transfersOut++;
    }

    if (type === "transfer" && fromId != null && toId != null) {
      const key = `${fromId}->${toId}`;
      const existing = routeMap.get(key);
      if (!existing) {
        routeMap.set(key, {
          fromGuildId: fromId,
          fromGuildName: fromName ?? `Gremio #${fromId}`,
          toGuildId: toId,
          toGuildName: toName ?? `Gremio #${toId}`,
          count: 1,
          latestAt: occurredAt,
          players: [{ id: playerId, name, level }],
        });
      } else {
        existing.count++;
        if (existing.players.length < 5) {
          existing.players.push({ id: playerId, name, level });
        }
      }
    }

    const curGid = toNum(r.current_guild_id);

    return {
      id: Number(r.id),
      type,
      source,
      occurredAt,
      detectedAt: toIso(r.detected_at) ?? occurredAt,
      role: Number(r.role ?? 0),
      fromGuild:
        fromId != null
          ? { id: fromId, name: fromName ?? `Gremio #${fromId}` }
          : null,
      toGuild:
        toId != null ? { id: toId, name: toName ?? `Gremio #${toId}` } : null,
      currentGuild:
        curGid != null
          ? {
              id: curGid,
              name: r.current_guild_name
                ? String(r.current_guild_name)
                : `Gremio #${curGid}`,
            }
          : null,
      player: {
        id: playerId,
        name,
        level,
        inRanking,
        rank,
        classId: toNum(r.class_id),
        exp: inRanking ? toNum(r.experience) : null,
        perHour:
          inRanking && rateGain != null
            ? hasRateWindow
              ? Math.round((rateGain * 3_600_000) / windowMs)
              : 0
            : null,
        active: inRanking && readings.previous != null && (recentGain ?? 0) > 0,
        day: dayGain,
        week: inRanking ? (toNum(r.week_gain) ?? 0) : null,
        month: inRanking ? (toNum(r.month_gain) ?? 0) : null,
        lastSeenAt: toIso(r.last_seen_at),
        trackedSince: inRanking ? toIso(r.first_at) : null,
      },
    };
  });

  const guildGrowth: GuildGrowthRow[] = guildRows
    .map((g) => {
      const a = accByGuild.get(g.guildId);
      const entries = a?.entries ?? 0;
      const exits = a?.exits ?? 0;
      return {
        id: g.guildId,
        name: g.name,
        leaderName: g.leaderName,
        memberCount: g.memberCount,
        scanned: g.membersSyncedAt != null,
        entries,
        exits,
        transfersIn: a?.transfersIn ?? 0,
        transfersOut: a?.transfersOut ?? 0,
        net: entries - exits,
        avgEntryLevel:
          a && a.entries > 0 ? Math.round(a.entryLevelSum / a.entries) : null,
        maxEntryLevel: a && a.maxEntryLevel > 0 ? a.maxEntryLevel : null,
        topRecruitName: a?.topRecruitName ?? null,
        highLevelEntries: a?.highLevelEntries ?? 0,
        recruitsDayExp: a?.recruitsDayExp ?? 0,
      };
    })
    .sort(
      (a, b) =>
        b.net - a.net ||
        b.entries - a.entries ||
        b.highLevelEntries - a.highLevelEntries ||
        b.memberCount - a.memberCount,
    );

  const positiveGrowth = guildGrowth.filter((g) => g.net > 0);
  const topGrowingGuild =
    positiveGrowth.length > 0
      ? {
          id: positiveGrowth[0].id,
          name: positiveGrowth[0].name,
          net: positiveGrowth[0].net,
          entries: positiveGrowth[0].entries,
          exits: positiveGrowth[0].exits,
        }
      : null;

  const transferRoutes = [...routeMap.values()].sort(
    (a, b) => b.count - a.count || Date.parse(b.latestAt) - Date.parse(a.latestAt),
  );

  return {
    window: windowKey,
    windowHours,
    since: sinceIso,
    timeZone,
    generatedAt: new Date().toISOString(),
    radar,
    kpis: {
      transfers,
      joins,
      leaves,
      highImpactMoves,
      topGrowingGuild,
    },
    guildGrowth,
    transferRoutes,
    events: allEvents.slice(0, 250),
  };
}
