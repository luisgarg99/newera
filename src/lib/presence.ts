/**
 * Online-presence model, calibrated against the live game API:
 * while a character is connected, the game re-saves it every ~150–210 s
 * (each player on their own fixed rhythm), refreshing `lastSeenAt` even when
 * the player is idle. A character whose `lastSeenAt` stops advancing has
 * logged out.
 */

/** Max age of `lastSeenAt` at read time (180 s = 3 min) for a character to count as online. */
export const ONLINE_LAG_SECONDS = 180;

/** Two consecutive saves further apart than this never belong to one session. */
export const SESSION_GAP_MINUTES = 20;

/** Presence history kept in the database. */
export const PRESENCE_RETENTION_DAYS = 35;

/** If the newest successful scan is older than this, nobody is reported online. */
export const STALE_SCAN_MINUTES = 15;

export type ScanWindow = { startedAt: Date; finishedAt: Date | null };

/**
 * Whether two consecutive `lastSeenAt` values of the same character belong to
 * one continuous session.
 *
 * `prevObservedAt` is the last time we read this character while it still had
 * `prev`: if that value was already older than ONLINE_LAG_SECONDS then, the
 * player was offline at that read, so `next` starts a new session. Rows read
 * before per-player read times existed fall back to whole-scan windows: any
 * scan that ran entirely inside the gap saw the player offline.
 */
export function isContinuousPresence(
  prev: Date,
  next: Date,
  prevObservedAt: Date | null,
  scans: ScanWindow[],
): boolean {
  const gap = next.getTime() - prev.getTime();
  if (gap <= 0 || gap > SESSION_GAP_MINUTES * 60_000) return false;

  if (prevObservedAt) {
    return prevObservedAt.getTime() - prev.getTime() <= ONLINE_LAG_SECONDS * 1000;
  }

  const offlineFrom = prev.getTime() + ONLINE_LAG_SECONDS * 1000;
  return !scans.some(
    (s) =>
      s.finishedAt != null &&
      s.startedAt.getTime() > offlineFrom &&
      s.finishedAt.getTime() < next.getTime(),
  );
}
