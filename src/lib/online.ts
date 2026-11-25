import { sql } from "drizzle-orm";
import { db } from "@/db";
import {
  ONLINE_LAG_SECONDS,
  SESSION_GAP_MINUTES,
  STALE_SCAN_MINUTES,
} from "@/lib/presence";
import { getAllPlayersScheduleMap, type PlayScheduleBrief } from "@/lib/stats";

export type OnlinePlayer = {
  id: number;
  name: string;
  classId: number;
  level: number;
  rank: number;
  guildId: number | null;
  guildName: string | null;
  online: boolean;
  /** Play time since the start of the visitor's day, in seconds. */
  secondsToday: number;
  /** Start of the current session (online players only). */
  sessionStart: string | null;
  sessionSeconds: number | null;
  lastSeenAt: string | null;
  schedule?: PlayScheduleBrief | null;
};

export type OnlineHour = {
  start: string;
  end: string;
  /** Distinct players connected at some point of the hour; null = before tracking began. */
  players: number | null;
  partial: boolean;
};

export type OnlineGuild = {
  id: number | null;
  name: string;
  online: number;
  playedToday: number;
};

export type OnlineReport = {
  timeZone: string;
  generatedAt: string;
  day: { start: string; end: string };
  tracking: { since: string | null; lastScanAt: string | null; stale: boolean };
  config: { onlineLagSeconds: number; sessionGapMinutes: number };
  summary: {
    onlineNow: number;
    playedToday: number;
    totalSecondsToday: number;
    avgSecondsToday: number;
    top: { id: number; name: string; secondsToday: number; online: boolean } | null;
    peakHour: { start: string; end: string; players: number } | null;
  };
  hours: OnlineHour[];
  guilds: OnlineGuild[];
  players: OnlinePlayer[];
};

const toIso = (value: unknown): string | null => {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

const toNum = (value: unknown): number | null => (value == null ? null : Number(value));

/**
 * Who is connected right now and how long everyone has played today (in the
 * visitor's time zone, so the ranking resets at their local midnight).
 */
export async function getOnlineReport(timeZone: string): Promise<OnlineReport> {
  const tz = sql`${timeZone}::text`;

  const [metaRes, playerRes, hourRes, scheduleMap] = await Promise.all([
    db.execute(sql`
      SELECT
        (date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS day_start,
        ((date_trunc('day', now() AT TIME ZONE ${tz}) + interval '1 day') AT TIME ZONE ${tz}) AS day_end,
        (SELECT min(observed_at) FROM player_presence) AS tracking_since,
        (SELECT finished_at FROM sync_runs
          WHERE status = 'success' ORDER BY started_at DESC LIMIT 1) AS last_scan_at
    `),
    db.execute(sql`
      WITH b AS (
        SELECT (date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS day_start
      ),
      latest_scan AS (
        SELECT max(started_at) AS started FROM sync_runs WHERE status = 'success'
      ),
      today AS (
        SELECT pp.player_id,
               sum(extract(epoch FROM pp.seen_at - GREATEST(pp.prev_seen_at, b.day_start)))::float8
                 AS seconds_today
        FROM player_presence pp
        CROSS JOIN b
        WHERE pp.seen_at > b.day_start AND pp.prev_seen_at IS NOT NULL
        GROUP BY pp.player_id
      ),
      flagged AS (
        SELECT
          p.player_id, p.name, p.class_id, p.level, p.rank, p.last_seen_at, p.session_start,
          (ls.started IS NOT NULL
            AND p.synced_at >= ls.started
            AND p.last_seen_at IS NOT NULL
            AND extract(epoch FROM COALESCE(p.observed_at, p.synced_at) - p.last_seen_at)
                  <= ${ONLINE_LAG_SECONDS}
          ) AS is_online
        FROM players p
        CROSS JOIN latest_scan ls
        WHERE p.rank IS NOT NULL
      )
      SELECT f.*, COALESCE(t.seconds_today, 0) AS seconds_today,
             g.current_guild_id, g.current_guild_name
      FROM flagged f
      LEFT JOIN today t ON t.player_id = f.player_id
      LEFT JOIN player_guild_state g ON g.player_id = f.player_id
      WHERE t.player_id IS NOT NULL OR f.is_online
    `),
    db.execute(sql`
      WITH b AS (
        SELECT date_trunc('day', now() AT TIME ZONE ${tz}) AS local_day,
               date_trunc('hour', now() AT TIME ZONE ${tz}) AS local_hour
      ),
      hours AS (
        SELECT (gs AT TIME ZONE ${tz}) AS start_ts,
               ((gs + interval '1 hour') AT TIME ZONE ${tz}) AS end_ts
        FROM b, generate_series(b.local_day, b.local_hour, interval '1 hour') AS gs
      )
      SELECT h.start_ts, h.end_ts,
        (SELECT count(DISTINCT pp.player_id) FROM player_presence pp
          WHERE pp.seen_at >= h.start_ts AND pp.seen_at < h.end_ts)::int AS players
      FROM hours h
      ORDER BY h.start_ts
    `),
    getAllPlayersScheduleMap(timeZone),
  ]);

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const m = metaRes.rows[0] ?? {};
  const trackingSince = toIso(m.tracking_since);
  const lastScanAt = toIso(m.last_scan_at);
  const stale = !lastScanAt || nowMs - Date.parse(lastScanAt) > STALE_SCAN_MINUTES * 60_000;

  const players: OnlinePlayer[] = playerRes.rows
    .map((r) => {
      const id = Number(r.player_id);
      const online = !stale && Boolean(r.is_online);
      const lastSeenAt = toIso(r.last_seen_at);
      const sessionStart = online ? toIso(r.session_start) : null;
      const sessionSeconds = online
        ? sessionStart && lastSeenAt
          ? Math.max(0, Math.round((Date.parse(lastSeenAt) - Date.parse(sessionStart)) / 1000))
          : 0
        : null;
      return {
        id,
        name: String(r.name),
        classId: Number(r.class_id),
        level: Number(r.level),
        rank: Number(r.rank),
        guildId: toNum(r.current_guild_id),
        guildName: r.current_guild_name ? String(r.current_guild_name) : null,
        online,
        secondsToday: Math.max(0, Math.round(Number(r.seconds_today ?? 0))),
        sessionStart,
        sessionSeconds,
        lastSeenAt,
        schedule: scheduleMap.get(id) ?? null,
      };
    })
    .filter((p) => p.secondsToday > 0 || p.online)
    .sort(
      (a, b) =>
        b.secondsToday - a.secondsToday ||
        Number(b.online) - Number(a.online) ||
        (b.sessionSeconds ?? 0) - (a.sessionSeconds ?? 0) ||
        b.level - a.level,
    );

  const sinceMs = trackingSince ? Date.parse(trackingSince) : null;
  const hours: OnlineHour[] = hourRes.rows.map((r) => {
    const start = toIso(r.start_ts) ?? nowIso;
    const end = toIso(r.end_ts) ?? nowIso;
    const beforeTracking = sinceMs == null || Date.parse(end) <= sinceMs;
    return {
      start,
      end,
      players: beforeTracking ? null : Number(r.players ?? 0),
      partial: sinceMs != null && Date.parse(start) < sinceMs && sinceMs < Date.parse(end),
    };
  });

  let peakHour: OnlineReport["summary"]["peakHour"] = null;
  for (const h of hours) {
    if (h.players != null && h.players > 0 && (!peakHour || h.players > peakHour.players)) {
      peakHour = { start: h.start, end: h.end, players: h.players };
    }
  }

  const guildMap = new Map<string, OnlineGuild>();
  for (const p of players) {
    const key = p.guildId == null ? "none" : String(p.guildId);
    const g = guildMap.get(key) ?? {
      id: p.guildId,
      name: p.guildName ?? "Sin gremio",
      online: 0,
      playedToday: 0,
    };
    if (p.online) g.online++;
    if (p.secondsToday > 0) g.playedToday++;
    guildMap.set(key, g);
  }
  const guilds = [...guildMap.values()].sort(
    (a, b) =>
      b.online - a.online || b.playedToday - a.playedToday || a.name.localeCompare(b.name, "es"),
  );

  const withTime = players.filter((p) => p.secondsToday > 0);
  const totalSecondsToday = withTime.reduce((sum, p) => sum + p.secondsToday, 0);
  const leader = withTime[0] ?? null;

  return {
    timeZone,
    generatedAt: nowIso,
    day: { start: toIso(m.day_start) ?? nowIso, end: toIso(m.day_end) ?? nowIso },
    tracking: { since: trackingSince, lastScanAt, stale },
    config: { onlineLagSeconds: ONLINE_LAG_SECONDS, sessionGapMinutes: SESSION_GAP_MINUTES },
    summary: {
      onlineNow: players.filter((p) => p.online).length,
      playedToday: players.length,
      totalSecondsToday,
      avgSecondsToday: withTime.length > 0 ? Math.round(totalSecondsToday / withTime.length) : 0,
      top: leader
        ? {
            id: leader.id,
            name: leader.name,
            secondsToday: leader.secondsToday,
            online: leader.online,
          }
        : null,
      peakHour,
    },
    hours,
    guilds,
    players,
  };
}
