import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { syncRuns } from "@/db/schema";
import { getRadarStatus, runGuildRadarSweep } from "@/lib/guild-radar";
import { warmDefaultGuilds } from "@/lib/guilds";
import { runSync, SYNC_INTERVAL_MS } from "@/lib/sync";

/** How often we check whether the next scan is due. */
const CHECK_EVERY_MS = 5_000;
/** Allow a few seconds of drift so a scan starting a hair early still counts as due. */
const TOLERANCE_MS = 2_000;
/** After a failed attempt, wait this long before trying again. */
const RETRY_AFTER_MS = 2 * 60_000;

const globalForScheduler = globalThis as typeof globalThis & {
  __grindHeroScheduler?: NodeJS.Timeout;
  __grindHeroLastAttempt?: number;
};

/** Start time of the most recent successful scan, in epoch milliseconds. */
async function lastSuccessfulStart(): Promise<number | null> {
  const [row] = await db
    .select({ startedAt: syncRuns.startedAt })
    .from(syncRuns)
    .where(eq(syncRuns.status, "success"))
    .orderBy(desc(syncRuns.startedAt))
    .limit(1);
  return row ? row.startedAt.getTime() : null;
}

/**
 * Continues building the initial 100% baseline of all PvP guild rosters right
 * after boot, pausing automatically whenever a 5-minute ranking scan runs.
 */
async function warmAllGuildRosters(): Promise<void> {
  await warmDefaultGuilds();
  for (let pass = 0; pass < 4; pass++) {
    const status = await getRadarStatus().catch(() => null);
    if (!status || status.scannedGuilds >= status.activeGuilds) break;
    await runGuildRadarSweep("background");
  }
}

/**
 * Starts a scan every SYNC_INTERVAL_MS (5 minutes) measured from the start of
 * the previous one, so readings stay exactly one interval apart. Right after
 * each ranking scan finishes, the idle ~3.5-minute window is used by the guild
 * movement radar to detect joins, leaves, and side-switches across all guilds.
 */
async function tick() {
  try {
    const now = Date.now();
    if (now - (globalForScheduler.__grindHeroLastAttempt ?? 0) < RETRY_AFTER_MS) return;

    const last = await lastSuccessfulStart();
    if (last != null && now - last < SYNC_INTERVAL_MS - TOLERANCE_MS) return;

    globalForScheduler.__grindHeroLastAttempt = now;
    const result = await runSync();
    if (result.status === "error") {
      console.error(`[grindhero] sincronización fallida: ${result.error}`);
    } else if (result.status === "success") {
      console.log(
        `[grindhero] ranking sincronizado: ${result.playersSeen} jugadores, ${result.playersChanged} con cambios`,
      );
      void runGuildRadarSweep("background");
    }
  } catch (err) {
    console.error("[grindhero] error en el planificador", err);
  }
}

export function startScheduler() {
  if (globalForScheduler.__grindHeroScheduler) return;

  setTimeout(() => void tick(), 4_000).unref();
  setTimeout(() => void warmAllGuildRosters(), 8_000).unref();
  const timer = setInterval(() => void tick(), CHECK_EVERY_MS);
  timer.unref();
  globalForScheduler.__grindHeroScheduler = timer;
}
