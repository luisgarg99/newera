import { desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { syncRuns } from "@/db/schema";
import { ONLINE_LAG_SECONDS, STALE_SCAN_MINUTES } from "@/lib/presence";

export type PlayScheduleBrief = {
  /** Habitual play window in the visitor's local time zone, e.g. "13:00–17:00" */
  range: string;
  /** Time of day in Spanish: "Madrugada" | "Mañana" | "Tarde" | "Noche" */
  period: "Madrugada" | "Mañana" | "Tarde" | "Noche";
  /** Peak hour of the day (0..23) in the visitor's local time zone */
  peakHour: number;
};

export type PlayerScheduleDetail = {
  summary: PlayScheduleBrief | null;
  online: boolean;
  secondsToday: number;
  sessionStart: string | null;
  sessionSeconds: number | null;
  /** Activity minutes for each hour of the day 0..23 in the visitor's local time zone */
  hoursOfDay: Array<{ hour: number; minutes: number }>;
  /** Share of activity (0..100%) in each time-of-day shift */
  shifts: {
    madrugada: number; // 00:00–06:00
    manana: number; // 06:00–12:00
    tarde: number; // 12:00–19:00
    noche: number; // 19:00–24:00
  };
  recentSessions: Array<{
    start: string;
    end: string;
    durationSeconds: number;
    ongoing: boolean;
  }>;
};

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
  /** Habitual play schedule in the visitor's time zone. */
  schedule?: PlayScheduleBrief | null;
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
 * Derives a player's main habitual play window (e.g. "13:00–17:00" · "Tarde")
 * from their 24-hour activity array (index 0..23 in the visitor's local time zone).
 */
export function summarizeScheduleFromHours(hours: number[]): PlayScheduleBrief | null {
  const maxVal = Math.max(...hours);
  if (maxVal <= 0) return null;

  let bestStart = 0;
  let bestSum = -1;
  for (let h = 0; h < 24; h++) {
    const sum =
      hours[h] + hours[(h + 1) % 24] + hours[(h + 2) % 24] + hours[(h + 3) % 24];
    if (sum > bestSum) {
      bestSum = sum;
      bestStart = h;
    }
  }

  let windowPeakHour = bestStart;
  let windowPeakVal = -1;
  for (let i = 0; i < 4; i++) {
    const h = (bestStart + i) % 24;
    if (hours[h] > windowPeakVal) {
      windowPeakVal = hours[h];
      windowPeakHour = h;
    }
  }

  const threshold = windowPeakVal * 0.2;
  let s = 0;
  let e = 3;
  while (s < e && hours[(bestStart + s) % 24] < threshold) s++;
  while (e > s && hours[(bestStart + e) % 24] < threshold) e--;

  const startH = (bestStart + s) % 24;
  const endH = (bestStart + e + 1) % 24;
  const pad = (n: number) => `${String(n).padStart(2, "0")}:00`;
  const period: PlayScheduleBrief["period"] =
    windowPeakHour < 6
      ? "Madrugada"
      : windowPeakHour < 12
        ? "Mañana"
        : windowPeakHour < 19
          ? "Tarde"
          : "Noche";

  return {
    range: `${pad(startH)}–${pad(endH)}`,
    period,
    peakHour: windowPeakHour,
  };
}

/**
 * Computes the habitual play schedule for all players in one query (~20 ms)
 * combining continuous presence intervals, historical EXP snapshots, and last_seen_at.
 */
export async function getAllPlayersScheduleMap(
  timeZone: string,
): Promise<Map<number, PlayScheduleBrief>> {
  const tz = sql`${timeZone}::text`;
  const res = await db.execute(sql`
    WITH first_snap AS (
      SELECT player_id, min(captured_at) AS first_at FROM snapshots GROUP BY player_id
    ),
    activity_events AS (
      SELECT
        pp.player_id,
        extract(hour FROM pp.seen_at AT TIME ZONE ${tz})::int AS hr,
        GREATEST(180.0, LEAST(900.0, extract(epoch FROM pp.seen_at - pp.prev_seen_at))) AS weight_s
      FROM player_presence pp
      WHERE pp.prev_seen_at IS NOT NULL
      UNION ALL
      SELECT
        s.player_id,
        extract(hour FROM s.captured_at AT TIME ZONE ${tz})::int AS hr,
        300.0 AS weight_s
      FROM snapshots s
      JOIN first_snap fs ON fs.player_id = s.player_id
      WHERE s.captured_at > fs.first_at
      UNION ALL
      SELECT
        p.player_id,
        extract(hour FROM p.last_seen_at AT TIME ZONE ${tz})::int AS hr,
        60.0 AS weight_s
      FROM players p
      WHERE p.last_seen_at IS NOT NULL
    )
    SELECT player_id, hr, round(sum(weight_s))::int AS secs
    FROM activity_events
    WHERE hr BETWEEN 0 AND 23
    GROUP BY player_id, hr
  `);

  const hoursByPlayer = new Map<number, number[]>();
  for (const r of res.rows) {
    const id = Number(r.player_id);
    const hr = Number(r.hr);
    const secs = Number(r.secs ?? 0);
    if (hr < 0 || hr > 23 || secs <= 0) continue;
    let arr = hoursByPlayer.get(id);
    if (!arr) {
      arr = Array<number>(24).fill(0);
      hoursByPlayer.set(id, arr);
    }
    arr[hr] += secs;
  }

  const out = new Map<number, PlayScheduleBrief>();
  for (const [id, arr] of hoursByPlayer) {
    const brief = summarizeScheduleFromHours(arr);
    if (brief) out.set(id, brief);
  }
  return out;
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

  const [meta, rows, scheduleMap, [lastRun], [lastSuccess]] = await Promise.all([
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
    getAllPlayersScheduleMap(timeZone),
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
    players: rows.rows.map((r) => {
      const id = Number(r.player_id);
      return {
        id,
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
        schedule: scheduleMap.get(id) ?? null,
      };
    }),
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

/**
 * Full 24-hour play schedule, shift distribution, online status, and recent
 * sessions for a single player in the visitor's local time zone.
 */
export async function getPlayerScheduleDetail(
  playerId: number,
  timeZone: string,
): Promise<PlayerScheduleDetail> {
  const tz = sql`${timeZone}::text`;

  const [hourRes, statusRes, sessionsRes] = await Promise.all([
    db.execute(sql`
      WITH first_snap AS (
        SELECT min(captured_at) AS first_at FROM snapshots WHERE player_id = ${playerId}
      ),
      events AS (
        SELECT
          extract(hour FROM pp.seen_at AT TIME ZONE ${tz})::int AS hr,
          GREATEST(180.0, LEAST(900.0, extract(epoch FROM pp.seen_at - pp.prev_seen_at))) AS weight_s
        FROM player_presence pp
        WHERE pp.player_id = ${playerId} AND pp.prev_seen_at IS NOT NULL
        UNION ALL
        SELECT
          extract(hour FROM s.captured_at AT TIME ZONE ${tz})::int AS hr,
          300.0 AS weight_s
        FROM snapshots s, first_snap fs
        WHERE s.player_id = ${playerId}
          AND s.captured_at > fs.first_at
          AND NOT EXISTS (
            SELECT 1 FROM player_presence pp
            WHERE pp.player_id = ${playerId}
              AND pp.seen_at BETWEEN s.captured_at - interval '10 minutes'
                                 AND s.captured_at + interval '10 minutes'
          )
        UNION ALL
        SELECT
          extract(hour FROM p.last_seen_at AT TIME ZONE ${tz})::int AS hr,
          60.0 AS weight_s
        FROM players p
        WHERE p.player_id = ${playerId} AND p.last_seen_at IS NOT NULL
      )
      SELECT hr, round(sum(weight_s))::int AS secs
      FROM events
      WHERE hr BETWEEN 0 AND 23
      GROUP BY hr
      ORDER BY hr
    `),
    db.execute(sql`
      WITH b AS (
        SELECT (date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS day_start
      ),
      ls AS (
        SELECT max(started_at) AS started,
               (SELECT finished_at FROM sync_runs WHERE status = 'success' ORDER BY started_at DESC LIMIT 1) AS last_finished
        FROM sync_runs WHERE status = 'success'
      ),
      today AS (
        SELECT COALESCE(
          sum(extract(epoch FROM pp.seen_at - GREATEST(pp.prev_seen_at, b.day_start)))::float8,
          0
        ) AS seconds_today
        FROM player_presence pp
        CROSS JOIN b
        WHERE pp.player_id = ${playerId}
          AND pp.seen_at > b.day_start
          AND pp.prev_seen_at IS NOT NULL
      )
      SELECT
        p.last_seen_at,
        p.session_start,
        ls.last_finished,
        (ls.started IS NOT NULL
          AND p.synced_at >= ls.started
          AND p.last_seen_at IS NOT NULL
          AND extract(epoch FROM COALESCE(p.observed_at, p.synced_at) - p.last_seen_at)
                <= ${ONLINE_LAG_SECONDS}
        ) AS is_online,
        today.seconds_today
      FROM players p
      CROSS JOIN ls
      CROSS JOIN today
      WHERE p.player_id = ${playerId}
      LIMIT 1
    `),
    db.execute(sql`
      SELECT
        session_start,
        max(seen_at) AS session_end,
        round(extract(epoch FROM max(seen_at) - session_start))::int AS duration_s
      FROM player_presence
      WHERE player_id = ${playerId}
      GROUP BY session_start
      HAVING max(seen_at) > session_start
      ORDER BY session_start DESC
      LIMIT 6
    `),
  ]);

  const secsByHour = Array<number>(24).fill(0);
  for (const r of hourRes.rows) {
    const hr = Number(r.hr);
    if (hr >= 0 && hr <= 23) secsByHour[hr] = Math.max(0, Number(r.secs ?? 0));
  }

  const summary = summarizeScheduleFromHours(secsByHour);
  const hoursOfDay = secsByHour.map((secs, hour) => ({
    hour,
    minutes: Math.round(secs / 60),
  }));

  const totalSecs = secsByHour.reduce((a, b) => a + b, 0);
  const pct = (slice: number[]) =>
    totalSecs > 0
      ? Math.round((slice.reduce((a, b) => a + b, 0) / totalSecs) * 100)
      : 0;

  const shifts = {
    madrugada: pct(secsByHour.slice(0, 6)),
    manana: pct(secsByHour.slice(6, 12)),
    tarde: pct(secsByHour.slice(12, 19)),
    noche: pct(secsByHour.slice(19, 24)),
  };

  const st = statusRes.rows[0] ?? {};
  const lastFinished = toIso(st.last_finished);
  const stale =
    !lastFinished || Date.now() - Date.parse(lastFinished) > STALE_SCAN_MINUTES * 60_000;
  const online = !stale && Boolean(st.is_online);
  const lastSeenAt = toIso(st.last_seen_at);
  const sessionStart = online ? toIso(st.session_start) : null;
  const sessionSeconds =
    online && sessionStart && lastSeenAt
      ? Math.max(0, Math.round((Date.parse(lastSeenAt) - Date.parse(sessionStart)) / 1000))
      : null;

  const recentSessions = sessionsRes.rows
    .map((r) => {
      const start = toIso(r.session_start);
      const end = toIso(r.session_end);
      if (!start || !end) return null;
      return {
        start,
        end,
        durationSeconds: Math.max(60, Number(r.duration_s ?? 0)),
        ongoing: Boolean(online && sessionStart && Date.parse(start) === Date.parse(sessionStart)),
      };
    })
    .filter((s): s is NonNullable<typeof s> => s !== null);

  return {
    summary,
    online,
    secondsToday: Math.max(0, Math.round(Number(st.seconds_today ?? 0))),
    sessionStart,
    sessionSeconds,
    hoursOfDay,
    shifts,
    recentSessions,
  };
}
