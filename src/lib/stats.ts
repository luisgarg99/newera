import { desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { syncRuns } from "@/db/schema";

export type PlayerRow = {
  id: number;
  rank: number;
  name: string;
  classId: number;
  level: number;
  exp: number;
  lastSeenAt: string | null;
  /** Experience per hour over the rate window (see Leaderboard.rate). */
  perHour: number;
  /** Gained experience between the two most recent readings. */
  active: boolean;
  /** Experience gained since the start of today / this week / this month. */
  day: number;
  week: number;
  month: number;
  /** When this player's own history begins (may be later than the period start). */
  trackedSince: string | null;
};

export type Leaderboard = {
  timeZone: string;
  generatedAt: string;
  tracking: {
    since: string | null;
    lastSyncAt: string | null;
    lastAttemptAt: string | null;
    lastError: string | null;
  };
  /**
   * The two readings EXP/h is measured between: the last two scans, about
   * 5 minutes apart. Null until there are two readings to compare.
   */
  rate: { from: string | null; to: string | null; minutes: number | null };
  periods: {
    day: { start: string };
    week: { start: string };
    month: { start: string };
  };
  players: PlayerRow[];
};

/** Experience gained in one calendar day or one clock hour. */
export type Bucket = {
  key: string; // YYYY-MM-DD for days, ISO instant for hours
  start: string; // ISO instant the bucket starts at
  gain: number | null; // null = no data for that bucket yet
  level: number | null;
  partial: boolean; // tracking started part-way through this bucket
};

const toIso = (value: unknown): string | null => {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

const toNum = (value: unknown): number | null => (value == null ? null : Number(value));

const pgZoneCache = new Map<string, boolean>();

/**
 * Returns a time zone both JavaScript and PostgreSQL understand, falling back
 * to UTC for anything unknown (the value comes from the browser).
 */
export async function resolveTimeZone(input: string | null | undefined): Promise<string> {
  const tz = (input ?? "").trim();
  if (!tz || tz.length > 64) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    return "UTC";
  }

  let known = pgZoneCache.get(tz);
  if (known === undefined) {
    const res = await db.execute(
      sql`SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = ${tz}) AS ok`,
    );
    known = Boolean(res.rows[0]?.ok);
    pgZoneCache.set(tz, known);
  }
  return known ? tz : "UTC";
}

/**
 * EXP/h is measured between the two most recent successful readings, which
 * are one scan interval (5 minutes) apart, and scaled to one hour. `previous`
 * is also the reference for "subiendo ahora".
 */
export async function getRateReadings() {
  const res = await db.execute(sql`
    WITH ok AS (SELECT started_at FROM sync_runs WHERE status = 'success'),
         latest AS (SELECT max(started_at) AS at FROM ok)
    SELECT
      latest.at AS latest_at,
      (SELECT max(started_at) FROM ok WHERE started_at < latest.at) AS previous_at
    FROM latest
  `);
  const row = res.rows[0] ?? {};
  const previous = toIso(row.previous_at);
  return {
    latest: toIso(row.latest_at),
    previous,
    base: previous,
  };
}

export async function getLeaderboard(timeZone: string): Promise<Leaderboard> {
  const tz = sql`${timeZone}::text`;
  const readings = await getRateReadings();
  const windowMs =
    readings.latest && readings.base ? Date.parse(readings.latest) - Date.parse(readings.base) : 0;

  const [meta, rows, [lastRun], [lastSuccess]] = await Promise.all([
    db.execute(sql`
      SELECT
        (date_trunc('day',   now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS day_start,
        (date_trunc('week',  now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS week_start,
        (date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS month_start,
        (SELECT min(captured_at) FROM snapshots) AS tracking_since
    `),
    // For each window the baseline is the player's last snapshot at or before
    // the window start; if their history starts later, their first snapshot.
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
        p.player_id, p.rank, p.name, p.class_id, p.level, p.experience, p.last_seen_at,
        f.captured_at AS first_at,
        p.experience - COALESCE(h.experience, f.experience, p.experience) AS rate_gain,
        p.experience - COALESCE(r.experience, f.experience, p.experience) AS recent_gain,
        p.experience - COALESCE(d.experience, f.experience, p.experience) AS day_gain,
        p.experience - COALESCE(w.experience, f.experience, p.experience) AS week_gain,
        p.experience - COALESCE(m.experience, f.experience, p.experience) AS month_gain
      FROM players p
      CROSS JOIN b
      LEFT JOIN LATERAL (
        SELECT s.experience, s.captured_at FROM snapshots s
        WHERE s.player_id = p.player_id
        ORDER BY s.captured_at ASC LIMIT 1
      ) f ON true
      LEFT JOIN LATERAL (
        SELECT s.experience FROM snapshots s
        WHERE s.player_id = p.player_id AND s.captured_at <= b.rate_start
        ORDER BY s.captured_at DESC LIMIT 1
      ) h ON true
      LEFT JOIN LATERAL (
        SELECT s.experience FROM snapshots s
        WHERE s.player_id = p.player_id AND s.captured_at <= b.previous_reading
        ORDER BY s.captured_at DESC LIMIT 1
      ) r ON true
      LEFT JOIN LATERAL (
        SELECT s.experience FROM snapshots s
        WHERE s.player_id = p.player_id AND s.captured_at <= b.day_start
        ORDER BY s.captured_at DESC LIMIT 1
      ) d ON true
      LEFT JOIN LATERAL (
        SELECT s.experience FROM snapshots s
        WHERE s.player_id = p.player_id AND s.captured_at <= b.week_start
        ORDER BY s.captured_at DESC LIMIT 1
      ) w ON true
      LEFT JOIN LATERAL (
        SELECT s.experience FROM snapshots s
        WHERE s.player_id = p.player_id AND s.captured_at <= b.month_start
        ORDER BY s.captured_at DESC LIMIT 1
      ) m ON true
      WHERE p.rank IS NOT NULL
      ORDER BY p.rank ASC, p.player_id ASC
    `),
    db.select().from(syncRuns).orderBy(desc(syncRuns.startedAt)).limit(1),
    db
      .select({ finishedAt: syncRuns.finishedAt })
      .from(syncRuns)
      .where(sql`${syncRuns.status} = 'success'`)
      .orderBy(desc(syncRuns.startedAt))
      .limit(1),
  ]);

  const m = meta.rows[0] ?? {};
  const now = new Date().toISOString();
  const hasWindow = windowMs > 0;

  return {
    timeZone,
    generatedAt: now,
    tracking: {
      since: toIso(m.tracking_since),
      lastSyncAt: toIso(lastSuccess?.finishedAt),
      lastAttemptAt: toIso(lastRun?.startedAt),
      lastError: lastRun?.status === "error" ? (lastRun.error ?? "Error desconocido") : null,
    },
    rate: {
      from: hasWindow ? readings.base : null,
      to: hasWindow ? readings.latest : null,
      minutes: hasWindow ? Math.round(windowMs / 60_000) : null,
    },
    periods: {
      day: { start: toIso(m.day_start) ?? now },
      week: { start: toIso(m.week_start) ?? now },
      month: { start: toIso(m.month_start) ?? now },
    },
    players: rows.rows.map((r) => ({
      id: Number(r.player_id),
      rank: Number(r.rank),
      name: String(r.name),
      classId: Number(r.class_id),
      level: Number(r.level),
      exp: Number(r.experience),
      lastSeenAt: toIso(r.last_seen_at),
      // Gain over the window scaled to exactly one hour.
      perHour: hasWindow ? Math.round((Number(r.rate_gain) * 3_600_000) / windowMs) : 0,
      active: readings.previous != null && Number(r.recent_gain) > 0,
      day: Number(r.day_gain),
      week: Number(r.week_gain),
      month: Number(r.month_gain),
      trackedSince: toIso(r.first_at),
    })),
  };
}

/**
 * Experience gained by one player in each of the last `count` calendar days
 * (in the visitor's time zone) or clock hours.
 */
export async function getPlayerBuckets(
  playerId: number,
  timeZone: string,
  unit: "day" | "hour",
  count: number,
): Promise<Bucket[]> {
  const tz = sql`${timeZone}::text`;
  const span = Math.max(1, Math.min(count, 90)) - 1;

  // Hours are stepped as real instants so daylight-saving changes can't make
  // two buckets overlap; days follow the visitor's local calendar.
  const buckets =
    unit === "hour"
      ? sql`
          SELECT NULL::text AS day, gs AS start_ts, gs + interval '1 hour' AS end_ts
          FROM generate_series(
            date_trunc('hour', now()) - make_interval(hours => ${span}),
            date_trunc('hour', now()),
            interval '1 hour'
          ) AS gs`
      : sql`
          SELECT
            to_char(gs, 'YYYY-MM-DD') AS day,
            (gs AT TIME ZONE ${tz}) AS start_ts,
            ((gs + interval '1 day') AT TIME ZONE ${tz}) AS end_ts
          FROM generate_series(
            date_trunc('day', now() AT TIME ZONE ${tz}) - make_interval(days => ${span}),
            date_trunc('day', now() AT TIME ZONE ${tz}),
            interval '1 day'
          ) AS gs`;

  const res = await db.execute(sql`
    WITH d AS (${buckets})
    SELECT
      d.day,
      d.start_ts,
      before.experience AS start_exp,
      first_in.experience AS first_exp,
      last_in.experience AS end_exp,
      last_in.level AS end_level
    FROM d
    LEFT JOIN LATERAL (
      SELECT s.experience FROM snapshots s
      WHERE s.player_id = ${playerId} AND s.captured_at <= d.start_ts
      ORDER BY s.captured_at DESC LIMIT 1
    ) before ON true
    LEFT JOIN LATERAL (
      SELECT s.experience FROM snapshots s
      WHERE s.player_id = ${playerId} AND s.captured_at > d.start_ts AND s.captured_at <= d.end_ts
      ORDER BY s.captured_at ASC LIMIT 1
    ) first_in ON true
    LEFT JOIN LATERAL (
      SELECT s.experience, s.level FROM snapshots s
      WHERE s.player_id = ${playerId} AND s.captured_at <= d.end_ts
      ORDER BY s.captured_at DESC LIMIT 1
    ) last_in ON true
    ORDER BY d.start_ts ASC
  `);

  return res.rows.map((r) => {
    const startExp = toNum(r.start_exp);
    const base = startExp ?? toNum(r.first_exp);
    const end = toNum(r.end_exp);
    const start = toIso(r.start_ts) ?? "";
    return {
      key: r.day == null ? start : String(r.day),
      start,
      gain: base != null && end != null ? end - base : null,
      level: toNum(r.end_level),
      partial: startExp == null && base != null,
    };
  });
}
