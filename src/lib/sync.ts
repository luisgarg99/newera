import { and, desc, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { ensureDatabaseSchema } from "@/db/bootstrap";
import { runInBackground } from "@/lib/background";
import { syncDiscordOnlineBoard } from "@/lib/discord";
import { playerPresence, players, snapshots, syncRuns } from "@/db/schema";
import { fetchFullRanking } from "@/lib/grindhero";
import {
  isContinuousPresence,
  PRESENCE_RETENTION_DAYS,
  SESSION_GAP_MINUTES,
} from "@/lib/presence";

/** How often the background scheduler scans the game's ranking. */
export const SYNC_INTERVAL_MS = 5 * 60_000;
/** Minimum gap between scans, so the public "refresh" button can't hammer the game API. */
export const MIN_SYNC_GAP_MS = 2 * 60_000;
/** Snapshots older than this are thinned out (monthly stats need ~31 days). */
const RETENTION_DAYS = 120;

export type SyncResult =
  | { status: "success"; playersSeen: number; playersChanged: number; finishedAt: string }
  | { status: "skipped"; lastSyncAt: string; nextAllowedAt: string }
  | { status: "busy" }
  | { status: "error"; error: string };

/** A reading can't legitimately be "running" for longer than this. */
const STALE_RUNNING_MS = 6 * 60_000;

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

export type SyncState = { running: boolean; page: number; totalPages: number };

export type SyncRequest =
  | { status: "started" }
  | { status: "running" }
  | { status: "skipped"; lastSyncAt: string; nextAllowedAt: string };

// Route handlers and instrumentation are bundled separately, so the in-flight
// lock has to live on globalThis to be shared by the whole process.
const globalForSync = globalThis as typeof globalThis & {
  __grindHeroSyncInFlight?: Promise<SyncResult> | null;
  __grindHeroSyncProgress?: { page: number; totalPages: number } | null;
};

export async function getLastSuccessfulSync(): Promise<Date | null> {
  const [row] = await db
    .select({ finishedAt: syncRuns.finishedAt })
    .from(syncRuns)
    .where(eq(syncRuns.status, "success"))
    .orderBy(desc(syncRuns.startedAt))
    .limit(1);
  return row?.finishedAt ?? null;
}

/** Whether a scan is in flight and how far along it is (for the UI). */
export function getSyncState(): SyncState {
  const progress = globalForSync.__grindHeroSyncProgress;
  return {
    running: Boolean(globalForSync.__grindHeroSyncInFlight),
    page: progress?.page ?? 0,
    totalPages: progress?.totalPages ?? 0,
  };
}

function cooldown(last: Date | null) {
  if (!last || Date.now() - last.getTime() >= MIN_SYNC_GAP_MS) return null;
  return {
    status: "skipped" as const,
    lastSyncAt: last.toISOString(),
    nextAllowedAt: new Date(last.getTime() + MIN_SYNC_GAP_MS).toISOString(),
  };
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function performSync(): Promise<SyncResult> {
  await ensureDatabaseSchema();
  const [previous] = await db
    .select({ startedAt: syncRuns.startedAt, finishedAt: syncRuns.finishedAt })
    .from(syncRuns)
    .where(eq(syncRuns.status, "success"))
    .orderBy(desc(syncRuns.startedAt))
    .limit(1);
  const tooSoon = cooldown(previous?.finishedAt ?? null);
  if (tooSoon) return tooSoon;

  // Rows still "running" long after a reading could take were cut short
  // (server stopped, serverless function frozen or timed out).
  await db
    .update(syncRuns)
    .set({
      status: "error",
      finishedAt: new Date(),
      error: "Interrumpida: el servidor se detuvo a mitad de la lectura",
    })
    .where(
      and(
        eq(syncRuns.status, "running"),
        lt(syncRuns.startedAt, new Date(Date.now() - STALE_RUNNING_MS)),
      ),
    );

  // A unique index allows a single "running" row, so on serverless hosts two
  // instances can never read the ranking at the same time.
  const capturedAt = new Date();
  const inserted = await db
    .insert(syncRuns)
    .values({ startedAt: capturedAt, status: "running" })
    .returning({ id: syncRuns.id })
    .catch((err: unknown) => {
      if (isUniqueViolation(err)) return null;
      throw err;
    });
  if (!inserted) return { status: "busy" };
  const [run] = inserted;

  try {
    const entries = await fetchFullRanking((page, totalPages) => {
      globalForSync.__grindHeroSyncProgress = { page, totalPages };
    });
    const ids = entries.map((e) => e.playerId);
    let changedCount = 0;

    await db.transaction(async (tx) => {
      const existing = await tx
        .select({
          playerId: players.playerId,
          experience: players.experience,
          level: players.level,
          lastSeenAt: players.lastSeenAt,
          observedAt: players.observedAt,
          sessionStart: players.sessionStart,
        })
        .from(players)
        .where(inArray(players.playerId, ids));
      const known = new Map(existing.map((p) => [p.playerId, p]));

      // Only players that are new or whose numbers moved get a history row.
      const changed = entries.filter((e) => {
        const prev = known.get(e.playerId);
        return !prev || prev.experience !== e.experience || prev.level !== e.level;
      });
      changedCount = changed.length;

      // Online presence: each new "last seen" value is a save the game made
      // while the character was connected. Link it to the previous value when
      // both belong to the same continuous session.
      const recentScans = await tx
        .select({ startedAt: syncRuns.startedAt, finishedAt: syncRuns.finishedAt })
        .from(syncRuns)
        .where(
          and(
            eq(syncRuns.status, "success"),
            gte(
              syncRuns.startedAt,
              new Date(capturedAt.getTime() - 2 * SESSION_GAP_MINUTES * 60_000),
            ),
          ),
        );

      const sessionStartById = new Map<number, Date | null>();
      const presenceRows: Array<typeof playerPresence.$inferInsert> = [];
      for (const e of entries) {
        const prev = known.get(e.playerId);
        const prevSeen = prev?.lastSeenAt ?? null;
        let sessionStart: Date | null = prev?.sessionStart ?? null;

        if (e.lastSeenAt && (!prevSeen || e.lastSeenAt.getTime() > prevSeen.getTime())) {
          const continuous =
            prevSeen != null &&
            isContinuousPresence(prevSeen, e.lastSeenAt, prev?.observedAt ?? null, recentScans);
          sessionStart = continuous ? (prev?.sessionStart ?? prevSeen) : e.lastSeenAt;
          presenceRows.push({
            playerId: e.playerId,
            seenAt: e.lastSeenAt,
            observedAt: e.fetchedAt,
            prevSeenAt: continuous ? prevSeen : null,
            sessionStart: sessionStart ?? e.lastSeenAt,
          });
        }
        sessionStartById.set(e.playerId, sessionStart);
      }

      for (const group of chunk(entries, 500)) {
        await tx
          .insert(players)
          .values(
            group.map((e) => ({
              playerId: e.playerId,
              name: e.name,
              classId: e.classId,
              level: e.level,
              experience: e.experience,
              rank: e.rank,
              lastSeenAt: e.lastSeenAt,
              firstTrackedAt: capturedAt,
              syncedAt: capturedAt,
              observedAt: e.fetchedAt,
              sessionStart: sessionStartById.get(e.playerId) ?? null,
            })),
          )
          .onConflictDoUpdate({
            target: players.playerId,
            set: {
              name: sql`excluded.name`,
              classId: sql`excluded.class_id`,
              level: sql`excluded.level`,
              experience: sql`excluded.experience`,
              rank: sql`excluded.rank`,
              lastSeenAt: sql`excluded.last_seen_at`,
              syncedAt: sql`excluded.synced_at`,
              observedAt: sql`excluded.observed_at`,
              sessionStart: sql`excluded.session_start`,
            },
          });
      }

      // A scan takes about a minute, so a player swapping places across a
      // page boundary mid-scan can be missed once. Only treat a player as
      // gone from the ranking after missing two scans in a row.
      const goneBefore = previous?.startedAt ?? capturedAt;
      await tx
        .update(players)
        .set({ rank: null })
        .where(and(isNotNull(players.rank), lt(players.syncedAt, goneBefore)));

      for (const group of chunk(changed, 1000)) {
        await tx.insert(snapshots).values(
          group.map((e) => ({
            playerId: e.playerId,
            experience: e.experience,
            level: e.level,
            capturedAt,
          })),
        );
      }

      for (const group of chunk(presenceRows, 1000)) {
        await tx.insert(playerPresence).values(group).onConflictDoNothing();
      }
      await tx.execute(sql`
        DELETE FROM player_presence
        WHERE seen_at < now() - make_interval(days => ${PRESENCE_RETENTION_DAYS})
      `);

      // Thin out old history but always keep each player's newest row before
      // the cutoff, so there is still a baseline for long-idle players.
      await tx.execute(sql`
        DELETE FROM snapshots s
        WHERE s.captured_at < now() - make_interval(days => ${RETENTION_DAYS})
          AND EXISTS (
            SELECT 1 FROM snapshots newer
            WHERE newer.player_id = s.player_id
              AND newer.captured_at > s.captured_at
              AND newer.captured_at < now() - make_interval(days => ${RETENTION_DAYS})
          )
      `);

      await tx
        .update(syncRuns)
        .set({
          status: "success",
          finishedAt: new Date(),
          playersSeen: entries.length,
          playersChanged: changed.length,
        })
        .where(eq(syncRuns.id, run.id));
    });

    // Update the live Discord status message in the background if a webhook is configured.
    runInBackground(() => syncDiscordOnlineBoard());

    return {
      status: "success",
      playersSeen: entries.length,
      playersChanged: changedCount,
      finishedAt: new Date().toISOString(),
    };
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    await db
      .update(syncRuns)
      .set({ status: "error", finishedAt: new Date(), error: message })
      .where(eq(syncRuns.id, run.id))
      .catch(() => undefined);
    return { status: "error", error: message };
  }
}

/**
 * Scans the game's ranking and stores the results. Concurrent callers share
 * one scan, and calls made too soon after a successful scan are skipped.
 */
export function runSync(): Promise<SyncResult> {
  const inFlight = globalForSync.__grindHeroSyncInFlight;
  if (inFlight) return inFlight;

  const promise = performSync()
    .catch((err): SyncResult => ({
      status: "error",
      error: err instanceof Error ? err.message : String(err),
    }))
    .finally(() => {
      globalForSync.__grindHeroSyncInFlight = null;
      globalForSync.__grindHeroSyncProgress = null;
    });

  globalForSync.__grindHeroSyncInFlight = promise;
  return promise;
}

/**
 * Starts a scan in the background and returns immediately. A scan takes
 * about a minute, so callers follow its progress through getSyncState().
 */
export async function requestSync(): Promise<SyncRequest> {
  if (globalForSync.__grindHeroSyncInFlight) return { status: "running" };
  const tooSoon = cooldown(await getLastSuccessfulSync());
  if (tooSoon) return tooSoon;
  if (globalForSync.__grindHeroSyncInFlight) return { status: "running" };
  runInBackground(() => runSync());
  return { status: "started" };
}
