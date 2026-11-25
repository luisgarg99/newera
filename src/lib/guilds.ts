import { and, asc, desc, eq, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  guildMemberEvents,
  guildMembers,
  guildPopulationSnapshots,
  guilds,
  playerGuildState,
  syncRuns,
} from "@/db/schema";
import {
  DEFAULT_GUILD_ID,
  fetchGuildRoster,
  fetchPvpGuilds,
  GuildNotFoundError,
  type RequestPriority,
  SERVER_NAME,
} from "@/lib/grindhero";
import { runInBackground } from "@/lib/background";
import {
  getAllPlayersScheduleMap,
  getRateReadings,
  type PlayScheduleBrief,
} from "@/lib/stats";

/** Refresh the PvP guild directory in the background every 30 minutes. */
const GUILD_LIST_TTL_MS = 30 * 60_000;
/** Refresh an opened guild's roster in the background after 15 minutes. */
const GUILD_ROSTER_TTL_MS = 15 * 60_000;
/** Minimum gap between manual roster refreshes for the same guild. */
export const GUILD_REFRESH_COOLDOWN_MS = 2 * 60_000;

export type GuildDirectoryItem = {
  id: number;
  name: string;
  server: string;
  leaderPlayerId: number | null;
  leaderName: string | null;
  memberCount: number;
  membersSyncedAt: string | null;
};

export type GuildDirectoryResponse = {
  defaultGuildId: number;
  syncedAt: string | null;
  guilds: GuildDirectoryItem[];
};

export type GuildMemberRow = {
  id: number;
  name: string;
  role: number; // 2 = Líder, 1 = Capitán, 0 = Miembro
  joinedAt: string | null;
  level: number;
  inRanking: boolean;
  rank: number | null;
  classId: number | null;
  exp: number | null;
  lastSeenAt: string | null;
  perHour: number | null;
  active: boolean;
  day: number | null;
  week: number | null;
  month: number | null;
  dayLevels: number | null;
  weekLevels: number | null;
  monthLevels: number | null;
  trackedSince: string | null;
  schedule?: PlayScheduleBrief | null;
};

export type GuildHourBucket = {
  start: string;
  gain: number | null;
  activeMembers: number;
};

export type GuildBriefMovement = {
  id: number;
  type: "join" | "leave" | "transfer";
  source: "live" | "official_joined_at";
  playerId: number;
  playerName: string;
  playerLevel: number;
  fromGuildId: number | null;
  fromGuildName: string | null;
  toGuildId: number | null;
  toGuildName: string | null;
  occurredAt: string;
};

export type GuildReport = {
  guild: {
    id: number;
    name: string;
    server: string;
    leaderPlayerId: number | null;
    leaderName: string | null;
    memberCount: number;
    trackedCount: number;
    membersSyncedAt: string | null;
  };
  timeZone: string;
  generatedAt: string;
  tracking: {
    since: string | null;
    lastSyncAt: string | null;
  };
  rate: { from: string | null; to: string | null; minutes: number | null };
  periods: {
    day: { start: string };
    week: { start: string };
    month: { start: string };
  };
  summary: {
    perHour: number;
    activeNow: number;
    day: { exp: number; gainers: number; levels: number };
    week: { exp: number; gainers: number; levels: number };
    month: { exp: number; gainers: number; levels: number };
    totalExp: number;
    avgLevel: number;
    maxLevel: number;
    topMemberName: string | null;
    activity: {
      seen24h: number;
      seen1to7d: number;
      inactive7d: number;
      unknownSeen: number;
    };
    classes: { classId: number; count: number }[];
  };
  recentMovements: GuildBriefMovement[];
  hours: GuildHourBucket[];
  members: GuildMemberRow[];
};

export type RosterRefreshResult =
  | { status: "success"; memberCount: number; syncedAt: string }
  | { status: "skipped"; syncedAt: string; nextAllowedAt: string };

const globalForGuilds = globalThis as typeof globalThis & {
  __grindHeroGuildListInFlight?: Promise<{ changedGuildIds: number[] }> | null;
  __grindHeroGuildRosterInFlight?: Map<number, Promise<void>>;
  __grindHeroActivitySeeded?: Promise<void> | null;
};

const toIso = (value: unknown): string | null => {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

const toNum = (value: unknown): number | null => (value == null ? null : Number(value));

function rosterLocks(): Map<number, Promise<void>> {
  if (!globalForGuilds.__grindHeroGuildRosterInFlight) {
    globalForGuilds.__grindHeroGuildRosterInFlight = new Map();
  }
  return globalForGuilds.__grindHeroGuildRosterInFlight;
}

/**
 * One-time idempotent migration so any guilds/rosters already stored in the
 * database before the movement radar was added immediately have population
 * baselines, `player_guild_state` rows, and 30-day official join events.
 */
export function ensureInitialActivitySeed(): Promise<void> {
  if (globalForGuilds.__grindHeroActivitySeeded) {
    return globalForGuilds.__grindHeroActivitySeeded;
  }

  const run = (async () => {
    await db.transaction(async (tx) => {
      // 1. Ensure every existing guild has at least one population snapshot.
      await tx.execute(sql`
        INSERT INTO guild_population_snapshots (guild_id, member_count, captured_at)
        SELECT g.guild_id, g.member_count, g.list_synced_at
        FROM guilds g
        WHERE NOT EXISTS (
          SELECT 1 FROM guild_population_snapshots s WHERE s.guild_id = g.guild_id
        )
      `);

      // 2. Seed recent (30-day) official join events for members not yet tracked in player_guild_state.
      await tx.execute(sql`
        INSERT INTO guild_member_events (
          event_type, player_id, player_name, player_level,
          from_guild_id, from_guild_name, to_guild_id, to_guild_name,
          role, source, occurred_at, detected_at
        )
        SELECT
          'join',
          gm.player_id,
          gm.name,
          gm.level,
          NULL,
          NULL,
          gm.guild_id,
          g.name,
          gm.role,
          'official_joined_at',
          gm.joined_at,
          gm.synced_at
        FROM guild_members gm
        JOIN guilds g ON g.guild_id = gm.guild_id
        WHERE gm.joined_at IS NOT NULL
          AND gm.joined_at >= now() - interval '30 days'
          AND NOT EXISTS (
            SELECT 1 FROM player_guild_state pgs WHERE pgs.player_id = gm.player_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM guild_member_events ev
            WHERE ev.player_id = gm.player_id AND ev.to_guild_id = gm.guild_id
          )
      `);

      // 3. Seed player_guild_state for any stored guild_members missing from it.
      await tx.execute(sql`
        INSERT INTO player_guild_state (
          player_id, player_name, level,
          current_guild_id, current_guild_name,
          previous_guild_id, previous_guild_name,
          joined_at, left_at, updated_at
        )
        SELECT DISTINCT ON (gm.player_id)
          gm.player_id,
          gm.name,
          gm.level,
          gm.guild_id,
          g.name,
          NULL,
          NULL,
          gm.joined_at,
          NULL,
          gm.synced_at
        FROM guild_members gm
        JOIN guilds g ON g.guild_id = gm.guild_id
        WHERE NOT EXISTS (
          SELECT 1 FROM player_guild_state pgs WHERE pgs.player_id = gm.player_id
        )
        ORDER BY gm.player_id, gm.synced_at DESC
        ON CONFLICT (player_id) DO NOTHING
      `);
    });
  })().catch((err) => {
    globalForGuilds.__grindHeroActivitySeeded = null;
    throw err;
  });

  globalForGuilds.__grindHeroActivitySeeded = run;
  return run;
}

/**
 * Downloads and upserts all Endora (PvP) guilds, recording population changes
 * and departures from disbanded guilds. Returns IDs of guilds whose roster
 * count or leader changed since our stored snapshot.
 */
export function syncGuildDirectory(options?: {
  priority?: RequestPriority;
}): Promise<{ changedGuildIds: number[] }> {
  if (globalForGuilds.__grindHeroGuildListInFlight) {
    return globalForGuilds.__grindHeroGuildListInFlight;
  }

  const run = (async () => {
    await ensureInitialActivitySeed();
    const entries = await fetchPvpGuilds({ priority: options?.priority });
    if (entries.length === 0) return { changedGuildIds: [] };

    const now = new Date();
    const ids = entries.map((e) => e.guildId);
    const changedGuildIds: number[] = [];

    await db.transaction(async (tx) => {
      const [existingGuilds, countRows] = await Promise.all([
        tx.select().from(guilds),
        tx.execute(sql`
          SELECT guild_id, count(*)::int AS cnt
          FROM guild_members
          GROUP BY guild_id
        `),
      ]);

      const prevById = new Map(existingGuilds.map((g) => [g.guildId, g]));
      const storedCountById = new Map(
        countRows.rows.map((r) => [Number(r.guild_id), Number(r.cnt)]),
      );

      const popInserts: Array<{ guildId: number; memberCount: number; capturedAt: Date }> = [];

      for (const e of entries) {
        const prev = prevById.get(e.guildId);
        const storedCnt = storedCountById.get(e.guildId) ?? 0;

        if (!prev || prev.memberCount !== e.memberCount) {
          popInserts.push({
            guildId: e.guildId,
            memberCount: e.memberCount,
            capturedAt: now,
          });
        }

        const countChanged =
          !prev ||
          prev.memberCount !== e.memberCount ||
          prev.leaderPlayerId !== e.leaderPlayerId ||
          (prev.membersSyncedAt != null && storedCnt !== e.memberCount);

        if (countChanged && (e.memberCount > 0 || storedCnt > 0)) {
          changedGuildIds.push(e.guildId);
        }
      }

      await tx
        .insert(guilds)
        .values(
          entries.map((e) => {
            const prev = prevById.get(e.guildId);
            // Empty 0-member guilds with no prior members don't need an HTTP roster call.
            const autoSyncedAt =
              e.memberCount === 0 && !prev?.membersSyncedAt ? now : null;
            return {
              guildId: e.guildId,
              name: e.name,
              server: e.server,
              leaderPlayerId: e.leaderPlayerId,
              leaderName: e.leaderName,
              memberCount: e.memberCount,
              listSyncedAt: now,
              membersSyncedAt: autoSyncedAt,
            };
          }),
        )
        .onConflictDoUpdate({
          target: guilds.guildId,
          set: {
            name: sql`excluded.name`,
            server: sql`excluded.server`,
            leaderPlayerId: sql`excluded.leader_player_id`,
            leaderName: sql`excluded.leader_name`,
            memberCount: sql`excluded.member_count`,
            listSyncedAt: sql`excluded.list_synced_at`,
            membersSyncedAt: sql`COALESCE(${guilds.membersSyncedAt}, excluded.members_synced_at)`,
          },
        });

      if (popInserts.length > 0) {
        await tx.insert(guildPopulationSnapshots).values(popInserts);
      }

      // Handle disbanded guilds: record departures so members joining new guilds
      // are properly flagged as side-switches ("cambio de bando").
      const disbanded = existingGuilds.filter((g) => !ids.includes(g.guildId));
      if (disbanded.length > 0) {
        const disbandedIds = disbanded.map((g) => g.guildId);
        const disbandedNameById = new Map(disbanded.map((g) => [g.guildId, g.name]));
        const departingMembers = await tx
          .select()
          .from(guildMembers)
          .where(inArray(guildMembers.guildId, disbandedIds));

        if (departingMembers.length > 0) {
          const depPlayerIds = departingMembers.map((m) => m.playerId);
          const states = await tx
            .select()
            .from(playerGuildState)
            .where(inArray(playerGuildState.playerId, depPlayerIds));
          const stateById = new Map(states.map((s) => [s.playerId, s]));

          for (const m of departingMembers) {
            const st = stateById.get(m.playerId);
            if (st && st.currentGuildId != null && st.currentGuildId !== m.guildId) {
              continue;
            }
            const gName = disbandedNameById.get(m.guildId) ?? `Gremio #${m.guildId}`;
            await tx.insert(guildMemberEvents).values({
              eventType: "leave",
              playerId: m.playerId,
              playerName: m.name,
              playerLevel: m.level,
              fromGuildId: m.guildId,
              fromGuildName: gName,
              toGuildId: null,
              toGuildName: null,
              role: m.role,
              source: "live",
              occurredAt: now,
              detectedAt: now,
            });
            await tx
              .insert(playerGuildState)
              .values({
                playerId: m.playerId,
                playerName: m.name,
                level: m.level,
                currentGuildId: null,
                currentGuildName: null,
                previousGuildId: m.guildId,
                previousGuildName: gName,
                joinedAt: st?.joinedAt ?? m.joinedAt,
                leftAt: now,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: playerGuildState.playerId,
                set: {
                  playerName: m.name,
                  level: m.level,
                  currentGuildId: null,
                  currentGuildName: null,
                  previousGuildId: m.guildId,
                  previousGuildName: gName,
                  leftAt: now,
                  updatedAt: now,
                },
              });
          }
        }

        await tx.delete(guildMembers).where(notInArray(guildMembers.guildId, ids));
        await tx.delete(guilds).where(notInArray(guilds.guildId, ids));
      }
    });

    return { changedGuildIds };
  })().finally(() => {
    globalForGuilds.__grindHeroGuildListInFlight = null;
  });

  globalForGuilds.__grindHeroGuildListInFlight = run;
  return run;
}

/**
 * Downloads and stores a single guild's member roster while diffing against
 * previous state to detect joins, leaves, and side-switches across PvP guilds.
 */
export function syncGuildRoster(
  guildId: number,
  options?: { priority?: RequestPriority },
): Promise<void> {
  const locks = rosterLocks();
  const existing = locks.get(guildId);
  if (existing) return existing;

  const run = (async () => {
    await ensureInitialActivitySeed();
    const roster = await fetchGuildRoster(guildId, { priority: options?.priority });
    const now = new Date();
    const leader = roster.members.find((m) => m.role === 2) ?? null;

    await db.transaction(async (tx) => {
      const [[prevGuild], prevMembers] = await Promise.all([
        tx.select().from(guilds).where(eq(guilds.guildId, guildId)).limit(1),
        tx.select().from(guildMembers).where(eq(guildMembers.guildId, guildId)),
      ]);

      const hadBaseline = Boolean(prevGuild?.membersSyncedAt);
      const prevById = new Map(prevMembers.map((m) => [m.playerId, m]));
      const nextById = new Map(roster.members.map((m) => [m.playerId, m]));

      const allPlayerIds = [...new Set([...prevById.keys(), ...nextById.keys()])];
      const nextPlayerIds = [...nextById.keys()];

      const [existingStates, otherRosterRows] = await Promise.all([
        allPlayerIds.length > 0
          ? tx
              .select()
              .from(playerGuildState)
              .where(inArray(playerGuildState.playerId, allPlayerIds))
          : Promise.resolve([]),
        nextPlayerIds.length > 0
          ? tx
              .select({
                playerId: guildMembers.playerId,
                guildId: guildMembers.guildId,
                guildName: guilds.name,
              })
              .from(guildMembers)
              .innerJoin(guilds, eq(guilds.guildId, guildMembers.guildId))
              .where(
                and(
                  inArray(guildMembers.playerId, nextPlayerIds),
                  ne(guildMembers.guildId, guildId),
                ),
              )
          : Promise.resolve([]),
      ]);

      const stateById = new Map(existingStates.map((s) => [s.playerId, s]));
      const otherById = new Map(otherRosterRows.map((o) => [o.playerId, o]));

      // 1. Departures from this guild (only when we already had a roster baseline).
      if (hadBaseline) {
        for (const prev of prevMembers) {
          if (nextById.has(prev.playerId)) continue;
          const st = stateById.get(prev.playerId);
          // If another guild's scan already spotted them there, the transfer was recorded.
          if (st && st.currentGuildId != null && st.currentGuildId !== guildId) {
            continue;
          }

          await tx.insert(guildMemberEvents).values({
            eventType: "leave",
            playerId: prev.playerId,
            playerName: prev.name,
            playerLevel: prev.level,
            fromGuildId: guildId,
            fromGuildName: roster.name,
            toGuildId: null,
            toGuildName: null,
            role: prev.role,
            source: "live",
            occurredAt: now,
            detectedAt: now,
          });

          await tx
            .insert(playerGuildState)
            .values({
              playerId: prev.playerId,
              playerName: prev.name,
              level: prev.level,
              currentGuildId: null,
              currentGuildName: null,
              previousGuildId: guildId,
              previousGuildName: roster.name,
              joinedAt: st?.joinedAt ?? prev.joinedAt,
              leftAt: now,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: playerGuildState.playerId,
              set: {
                playerName: prev.name,
                level: prev.level,
                currentGuildId: null,
                currentGuildName: null,
                previousGuildId: guildId,
                previousGuildName: roster.name,
                leftAt: now,
                updatedAt: now,
              },
            });
        }
      }

      // 2. Current & newly arrived members in this guild.
      const thirtyDaysAgoMs = now.getTime() - 30 * 86_400_000;
      const fourteenDaysAgo = new Date(now.getTime() - 14 * 86_400_000);
      const stateUpserts: Array<typeof playerGuildState.$inferInsert> = [];
      const eventInserts: Array<typeof guildMemberEvents.$inferInsert> = [];

      for (const m of roster.members) {
        const st = stateById.get(m.playerId);

        if (prevById.has(m.playerId)) {
          stateUpserts.push({
            playerId: m.playerId,
            playerName: m.name,
            level: m.level,
            currentGuildId: guildId,
            currentGuildName: roster.name,
            previousGuildId: st?.previousGuildId ?? null,
            previousGuildName: st?.previousGuildName ?? null,
            joinedAt: m.joinedAt ?? st?.joinedAt ?? null,
            leftAt: st?.leftAt ?? null,
            updatedAt: now,
          });
          continue;
        }

        const other = otherById.get(m.playerId);
        const activeOtherId =
          st?.currentGuildId != null && st.currentGuildId !== guildId
            ? st.currentGuildId
            : (other?.guildId ?? null);

        if (activeOtherId != null) {
          // Direct side-switch: player was still recorded in another guild's roster.
          const fromName =
            (st?.currentGuildId === activeOtherId
              ? st.currentGuildName
              : other?.guildName) ?? `Gremio #${activeOtherId}`;

          await tx
            .delete(guildMembers)
            .where(
              and(
                eq(guildMembers.guildId, activeOtherId),
                eq(guildMembers.playerId, m.playerId),
              ),
            );

          const occurredAt =
            m.joinedAt && m.joinedAt.getTime() >= thirtyDaysAgoMs ? m.joinedAt : now;

          eventInserts.push({
            eventType: "transfer",
            playerId: m.playerId,
            playerName: m.name,
            playerLevel: m.level,
            fromGuildId: activeOtherId,
            fromGuildName: fromName,
            toGuildId: guildId,
            toGuildName: roster.name,
            role: m.role,
            source: "live",
            occurredAt,
            detectedAt: now,
          });

          stateUpserts.push({
            playerId: m.playerId,
            playerName: m.name,
            level: m.level,
            currentGuildId: guildId,
            currentGuildName: roster.name,
            previousGuildId: activeOtherId,
            previousGuildName: fromName,
            joinedAt: m.joinedAt ?? now,
            leftAt: st?.leftAt ?? now,
            updatedAt: now,
          });
        } else if (
          st &&
          st.currentGuildId == null &&
          st.previousGuildId != null &&
          st.previousGuildId !== guildId
        ) {
          // Delayed side-switch: player left `previousGuildId` earlier and now joined `guildId`.
          const fromId = st.previousGuildId;
          const fromName = st.previousGuildName ?? `Gremio #${fromId}`;

          const [unlinkedLeave] = await tx
            .select()
            .from(guildMemberEvents)
            .where(
              and(
                eq(guildMemberEvents.playerId, m.playerId),
                eq(guildMemberEvents.eventType, "leave"),
                eq(guildMemberEvents.fromGuildId, fromId),
                isNull(guildMemberEvents.toGuildId),
                sql`${guildMemberEvents.occurredAt} >= ${fourteenDaysAgo}`,
              ),
            )
            .orderBy(desc(guildMemberEvents.occurredAt))
            .limit(1);

          if (unlinkedLeave) {
            const occurredAt =
              m.joinedAt && m.joinedAt >= unlinkedLeave.occurredAt ? m.joinedAt : now;
            await tx
              .update(guildMemberEvents)
              .set({
                eventType: "transfer",
                playerName: m.name,
                playerLevel: m.level,
                toGuildId: guildId,
                toGuildName: roster.name,
                role: m.role,
                occurredAt,
                detectedAt: now,
              })
              .where(eq(guildMemberEvents.id, unlinkedLeave.id));
          } else {
            const occurredAt =
              m.joinedAt && m.joinedAt.getTime() >= thirtyDaysAgoMs ? m.joinedAt : now;
            eventInserts.push({
              eventType: "transfer",
              playerId: m.playerId,
              playerName: m.name,
              playerLevel: m.level,
              fromGuildId: fromId,
              fromGuildName: fromName,
              toGuildId: guildId,
              toGuildName: roster.name,
              role: m.role,
              source: "live",
              occurredAt,
              detectedAt: now,
            });
          }

          stateUpserts.push({
            playerId: m.playerId,
            playerName: m.name,
            level: m.level,
            currentGuildId: guildId,
            currentGuildName: roster.name,
            previousGuildId: fromId,
            previousGuildName: fromName,
            joinedAt: m.joinedAt ?? now,
            leftAt: st.leftAt,
            updatedAt: now,
          });
        } else {
          // Fresh join (or historical 30-day official join on the guild's baseline scan).
          if (hadBaseline) {
            const occurredAt =
              m.joinedAt && m.joinedAt.getTime() >= thirtyDaysAgoMs ? m.joinedAt : now;
            eventInserts.push({
              eventType: "join",
              playerId: m.playerId,
              playerName: m.name,
              playerLevel: m.level,
              fromGuildId: null,
              fromGuildName: null,
              toGuildId: guildId,
              toGuildName: roster.name,
              role: m.role,
              source: "live",
              occurredAt,
              detectedAt: now,
            });
          } else if (m.joinedAt && m.joinedAt.getTime() >= thirtyDaysAgoMs) {
            eventInserts.push({
              eventType: "join",
              playerId: m.playerId,
              playerName: m.name,
              playerLevel: m.level,
              fromGuildId: null,
              fromGuildName: null,
              toGuildId: guildId,
              toGuildName: roster.name,
              role: m.role,
              source: "official_joined_at",
              occurredAt: m.joinedAt,
              detectedAt: now,
            });
          }

          stateUpserts.push({
            playerId: m.playerId,
            playerName: m.name,
            level: m.level,
            currentGuildId: guildId,
            currentGuildName: roster.name,
            previousGuildId: st?.previousGuildId ?? null,
            previousGuildName: st?.previousGuildName ?? null,
            joinedAt: m.joinedAt ?? (hadBaseline ? now : null),
            leftAt: st?.leftAt ?? null,
            updatedAt: now,
          });
        }
      }

      if (eventInserts.length > 0) {
        await tx.insert(guildMemberEvents).values(eventInserts);
      }

      if (stateUpserts.length > 0) {
        await tx
          .insert(playerGuildState)
          .values(stateUpserts)
          .onConflictDoUpdate({
            target: playerGuildState.playerId,
            set: {
              playerName: sql`excluded.player_name`,
              level: sql`excluded.level`,
              currentGuildId: sql`excluded.current_guild_id`,
              currentGuildName: sql`excluded.current_guild_name`,
              previousGuildId: sql`excluded.previous_guild_id`,
              previousGuildName: sql`excluded.previous_guild_name`,
              joinedAt: sql`excluded.joined_at`,
              leftAt: sql`excluded.left_at`,
              updatedAt: sql`excluded.updated_at`,
            },
          });
      }

      // 3. Upsert guild row, population snapshot, and current roster.
      await tx
        .insert(guilds)
        .values({
          guildId: roster.guildId,
          name: roster.name,
          server: SERVER_NAME,
          leaderPlayerId: leader?.playerId ?? null,
          leaderName: leader?.name ?? null,
          memberCount: roster.members.length,
          listSyncedAt: now,
          membersSyncedAt: now,
        })
        .onConflictDoUpdate({
          target: guilds.guildId,
          set: {
            name: roster.name,
            memberCount: roster.members.length,
            membersSyncedAt: now,
            ...(leader
              ? {
                  leaderPlayerId: leader.playerId,
                  leaderName: leader.name,
                }
              : {}),
          },
        });

      if (!prevGuild || prevGuild.memberCount !== roster.members.length) {
        await tx.insert(guildPopulationSnapshots).values({
          guildId,
          memberCount: roster.members.length,
          capturedAt: now,
        });
      }

      await tx.delete(guildMembers).where(eq(guildMembers.guildId, guildId));

      if (roster.members.length > 0) {
        await tx.insert(guildMembers).values(
          roster.members.map((m) => ({
            guildId,
            playerId: m.playerId,
            name: m.name,
            role: m.role,
            level: m.level,
            joinedAt: m.joinedAt,
            syncedAt: now,
          })),
        );
      }
    });
  })().finally(() => {
    locks.delete(guildId);
  });

  locks.set(guildId, run);
  return run;
}

/** Pre-warms the PvP guild directory and NEW ERA (#213) once after boot. */
export async function warmDefaultGuilds(): Promise<void> {
  try {
    await ensureInitialActivitySeed();
    const existing = await db
      .select({ guildId: guilds.guildId, membersSyncedAt: guilds.membersSyncedAt })
      .from(guilds);
    if (existing.length === 0) {
      await syncGuildDirectory({ priority: "low" });
    }
    const def = existing.find((g) => g.guildId === DEFAULT_GUILD_ID);
    if (!def?.membersSyncedAt) {
      await syncGuildRoster(DEFAULT_GUILD_ID, { priority: "low" }).catch(() => undefined);
    }
  } catch (err) {
    console.warn("[grindhero] no se pudo precargar la lista de gremios", err);
  }
}

export async function getGuildDirectory(): Promise<GuildDirectoryResponse> {
  await ensureInitialActivitySeed();
  let rows = await db
    .select()
    .from(guilds)
    .orderBy(desc(guilds.memberCount), asc(guilds.name));

  if (rows.length === 0) {
    await syncGuildDirectory();
    rows = await db
      .select()
      .from(guilds)
      .orderBy(desc(guilds.memberCount), asc(guilds.name));
  } else {
    const newest = rows.reduce(
      (max, r) => Math.max(max, r.listSyncedAt.getTime()),
      0,
    );
    if (Date.now() - newest > GUILD_LIST_TTL_MS) {
      runInBackground(() => syncGuildDirectory({ priority: "low" }));
    }
  }

  const syncedAt =
    rows.length > 0
      ? new Date(Math.max(...rows.map((r) => r.listSyncedAt.getTime()))).toISOString()
      : null;

  const hasDefault = rows.some((r) => r.guildId === DEFAULT_GUILD_ID);
  const fallbackId = rows[0]?.guildId ?? DEFAULT_GUILD_ID;

  return {
    defaultGuildId: hasDefault ? DEFAULT_GUILD_ID : fallbackId,
    syncedAt,
    guilds: rows.map((r) => ({
      id: r.guildId,
      name: r.name,
      server: r.server,
      leaderPlayerId: r.leaderPlayerId,
      leaderName: r.leaderName,
      memberCount: r.memberCount,
      membersSyncedAt: r.membersSyncedAt ? r.membersSyncedAt.toISOString() : null,
    })),
  };
}

/** Manual refresh of a guild's member roster, protected by a 2-minute cooldown. */
export async function refreshGuildRoster(guildId: number): Promise<RosterRefreshResult> {
  const [existing] = await db
    .select({
      memberCount: guilds.memberCount,
      membersSyncedAt: guilds.membersSyncedAt,
    })
    .from(guilds)
    .where(eq(guilds.guildId, guildId))
    .limit(1);

  if (
    existing?.membersSyncedAt &&
    Date.now() - existing.membersSyncedAt.getTime() < GUILD_REFRESH_COOLDOWN_MS
  ) {
    return {
      status: "skipped",
      syncedAt: existing.membersSyncedAt.toISOString(),
      nextAllowedAt: new Date(
        existing.membersSyncedAt.getTime() + GUILD_REFRESH_COOLDOWN_MS,
      ).toISOString(),
    };
  }

  await syncGuildRoster(guildId);

  const [updated] = await db
    .select({
      memberCount: guilds.memberCount,
      membersSyncedAt: guilds.membersSyncedAt,
    })
    .from(guilds)
    .where(eq(guilds.guildId, guildId))
    .limit(1);

  return {
    status: "success",
    memberCount: updated?.memberCount ?? 0,
    syncedAt: updated?.membersSyncedAt?.toISOString() ?? new Date().toISOString(),
  };
}

export async function getGuildReport(
  guildId: number,
  timeZone: string,
): Promise<GuildReport> {
  await ensureInitialActivitySeed();
  let [guildRow] = await db
    .select()
    .from(guilds)
    .where(eq(guilds.guildId, guildId))
    .limit(1);

  if (!guildRow || !guildRow.membersSyncedAt) {
    await syncGuildRoster(guildId);
    [guildRow] = await db
      .select()
      .from(guilds)
      .where(eq(guilds.guildId, guildId))
      .limit(1);
    if (!guildRow) throw new GuildNotFoundError(guildId);
  } else if (Date.now() - guildRow.membersSyncedAt.getTime() > GUILD_ROSTER_TTL_MS) {
    runInBackground(() => syncGuildRoster(guildId, { priority: "low" }));
  }

  const tz = sql`${timeZone}::text`;
  const readings = await getRateReadings();
  const windowMs =
    readings.latest && readings.base
      ? Date.parse(readings.latest) - Date.parse(readings.base)
      : 0;
  const hasWindow = windowMs > 0;

  const [meta, memberRows, hourRows, recentEventRows, [lastSuccess], scheduleMap] =
    await Promise.all([
    db.execute(sql`
      SELECT
        (date_trunc('day',   now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS day_start,
        (date_trunc('week',  now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS week_start,
        (date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS month_start,
        (SELECT min(captured_at) FROM snapshots) AS tracking_since
    `),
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
        gm.player_id,
        gm.name AS roster_name,
        gm.role,
        gm.level AS roster_level,
        gm.joined_at,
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
          ELSE NULL END AS month_gain,
        CASE WHEN p.rank IS NOT NULL
          THEN p.level - COALESCE(d.level, f.level, p.level)
          ELSE NULL END AS day_levels,
        CASE WHEN p.rank IS NOT NULL
          THEN p.level - COALESCE(w.level, f.level, p.level)
          ELSE NULL END AS week_levels,
        CASE WHEN p.rank IS NOT NULL
          THEN p.level - COALESCE(m.level, f.level, p.level)
          ELSE NULL END AS month_levels
      FROM guild_members gm
      CROSS JOIN b
      LEFT JOIN players p ON p.player_id = gm.player_id
      LEFT JOIN LATERAL (
        SELECT s.experience, s.level, s.captured_at FROM snapshots s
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
        SELECT s.experience, s.level FROM snapshots s
        WHERE p.rank IS NOT NULL AND s.player_id = p.player_id AND s.captured_at <= b.day_start
        ORDER BY s.captured_at DESC LIMIT 1
      ) d ON true
      LEFT JOIN LATERAL (
        SELECT s.experience, s.level FROM snapshots s
        WHERE p.rank IS NOT NULL AND s.player_id = p.player_id AND s.captured_at <= b.week_start
        ORDER BY s.captured_at DESC LIMIT 1
      ) w ON true
      LEFT JOIN LATERAL (
        SELECT s.experience, s.level FROM snapshots s
        WHERE p.rank IS NOT NULL AND s.player_id = p.player_id AND s.captured_at <= b.month_start
        ORDER BY s.captured_at DESC LIMIT 1
      ) m ON true
      WHERE gm.guild_id = ${guildId}
      ORDER BY gm.level DESC, gm.player_id ASC
    `),
    db.execute(sql`
      WITH tracked AS (
        SELECT gm.player_id
        FROM guild_members gm
        JOIN players p ON p.player_id = gm.player_id
        WHERE gm.guild_id = ${guildId} AND p.rank IS NOT NULL
      ),
      buckets AS (
        SELECT gs AS start_ts, gs + interval '1 hour' AS end_ts
        FROM generate_series(
          date_trunc('hour', now()) - interval '23 hours',
          date_trunc('hour', now()),
          interval '1 hour'
        ) AS gs
      ),
      per_member AS (
        SELECT
          b.start_ts,
          last_in.experience - COALESCE(before.experience, first_in.experience) AS gain
        FROM buckets b
        CROSS JOIN tracked t
        LEFT JOIN LATERAL (
          SELECT s.experience FROM snapshots s
          WHERE s.player_id = t.player_id AND s.captured_at <= b.start_ts
          ORDER BY s.captured_at DESC LIMIT 1
        ) before ON true
        LEFT JOIN LATERAL (
          SELECT s.experience FROM snapshots s
          WHERE s.player_id = t.player_id AND s.captured_at > b.start_ts AND s.captured_at <= b.end_ts
          ORDER BY s.captured_at ASC LIMIT 1
        ) first_in ON true
        LEFT JOIN LATERAL (
          SELECT s.experience FROM snapshots s
          WHERE s.player_id = t.player_id AND s.captured_at <= b.end_ts
          ORDER BY s.captured_at DESC LIMIT 1
        ) last_in ON true
      )
      SELECT
        b.start_ts,
        pm.total_gain,
        COALESCE(pm.active_members, 0) AS active_members
      FROM buckets b
      LEFT JOIN (
        SELECT
          start_ts,
          CASE WHEN count(gain) = 0 THEN NULL ELSE sum(gain)::bigint END AS total_gain,
          count(*) FILTER (WHERE gain > 0)::int AS active_members
        FROM per_member
        GROUP BY start_ts
      ) pm ON pm.start_ts = b.start_ts
      ORDER BY b.start_ts ASC
    `),
    db
      .select()
      .from(guildMemberEvents)
      .where(
        and(
          or(
            eq(guildMemberEvents.toGuildId, guildId),
            eq(guildMemberEvents.fromGuildId, guildId),
          ),
          sql`${guildMemberEvents.occurredAt} >= now() - interval '14 days'`,
        ),
      )
      .orderBy(desc(guildMemberEvents.occurredAt), desc(guildMemberEvents.id))
      .limit(6),
    db
      .select({ finishedAt: syncRuns.finishedAt })
      .from(syncRuns)
      .where(sql`${syncRuns.status} = 'success'`)
      .orderBy(desc(syncRuns.startedAt))
      .limit(1),
    getAllPlayersScheduleMap(timeZone),
  ]);

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const m = meta.rows[0] ?? {};

  const members: GuildMemberRow[] = memberRows.rows.map((r) => {
    const id = Number(r.player_id);
    const inRanking = r.rank != null;
    const rateGain = toNum(r.rate_gain);
    const recentGain = toNum(r.recent_gain);
    return {
      id,
      name: String(inRanking && r.ranked_name ? r.ranked_name : r.roster_name),
      role: Number(r.role),
      joinedAt: toIso(r.joined_at),
      level: Number(inRanking && r.ranked_level != null ? r.ranked_level : r.roster_level),
      inRanking,
      rank: toNum(r.rank),
      classId: toNum(r.class_id),
      exp: inRanking ? toNum(r.experience) : null,
      lastSeenAt: toIso(r.last_seen_at),
      perHour:
        inRanking && rateGain != null
          ? hasWindow
            ? Math.round((rateGain * 3_600_000) / windowMs)
            : 0
          : null,
      active: inRanking && readings.previous != null && (recentGain ?? 0) > 0,
      day: inRanking ? (toNum(r.day_gain) ?? 0) : null,
      week: inRanking ? (toNum(r.week_gain) ?? 0) : null,
      month: inRanking ? (toNum(r.month_gain) ?? 0) : null,
      dayLevels: inRanking ? (toNum(r.day_levels) ?? 0) : null,
      weekLevels: inRanking ? (toNum(r.week_levels) ?? 0) : null,
      monthLevels: inRanking ? (toNum(r.month_levels) ?? 0) : null,
      trackedSince: inRanking ? toIso(r.first_at) : null,
      schedule: scheduleMap.get(id) ?? null,
    };
  });

  let perHour = 0;
  let activeNow = 0;
  let dayExp = 0;
  let dayGainers = 0;
  let dayLevels = 0;
  let weekExp = 0;
  let weekGainers = 0;
  let weekLevels = 0;
  let monthExp = 0;
  let monthGainers = 0;
  let monthLevels = 0;
  let totalExp = 0;
  let trackedCount = 0;
  let levelSum = 0;
  let maxLevel = 0;
  let topMemberName: string | null = null;
  let seen24h = 0;
  let seen1to7d = 0;
  let inactive7d = 0;
  let unknownSeen = 0;
  const classCounts = new Map<number, number>();

  const DAY_MS = 24 * 3_600_000;
  const WEEK_MS = 7 * DAY_MS;

  for (const mem of members) {
    levelSum += mem.level;
    if (mem.level > maxLevel) {
      maxLevel = mem.level;
      topMemberName = mem.name;
    }

    if (mem.classId != null) {
      classCounts.set(mem.classId, (classCounts.get(mem.classId) ?? 0) + 1);
    }

    if (mem.lastSeenAt) {
      const age = nowMs - Date.parse(mem.lastSeenAt);
      if (age <= DAY_MS) seen24h++;
      else if (age <= WEEK_MS) seen1to7d++;
      else inactive7d++;
    } else {
      unknownSeen++;
    }

    if (mem.inRanking) {
      trackedCount++;
      totalExp += mem.exp ?? 0;
      perHour += mem.perHour ?? 0;
      if (mem.active) activeNow++;

      const d = mem.day ?? 0;
      const w = mem.week ?? 0;
      const mo = mem.month ?? 0;
      dayExp += d;
      weekExp += w;
      monthExp += mo;
      if (d > 0) dayGainers++;
      if (w > 0) weekGainers++;
      if (mo > 0) monthGainers++;
      dayLevels += mem.dayLevels ?? 0;
      weekLevels += mem.weekLevels ?? 0;
      monthLevels += mem.monthLevels ?? 0;
    }
  }

  const classes = [...classCounts.entries()]
    .map(([classId, count]) => ({ classId, count }))
    .sort((a, b) => b.count - a.count || a.classId - b.classId);

  const hours: GuildHourBucket[] = hourRows.rows.map((r) => ({
    start: toIso(r.start_ts) ?? "",
    gain: toNum(r.total_gain),
    activeMembers: Number(r.active_members ?? 0),
  }));

  const recentMovements: GuildBriefMovement[] = recentEventRows.map((ev) => ({
    id: ev.id,
    type:
      ev.eventType === "transfer" || ev.eventType === "leave" ? ev.eventType : "join",
    source: ev.source === "official_joined_at" ? "official_joined_at" : "live",
    playerId: ev.playerId,
    playerName: ev.playerName,
    playerLevel: ev.playerLevel,
    fromGuildId: ev.fromGuildId,
    fromGuildName: ev.fromGuildName,
    toGuildId: ev.toGuildId,
    toGuildName: ev.toGuildName,
    occurredAt: ev.occurredAt.toISOString(),
  }));

  const leaderFromRoster = members.find((mem) => mem.role === 2);

  return {
    guild: {
      id: guildRow.guildId,
      name: guildRow.name,
      server: guildRow.server,
      leaderPlayerId: guildRow.leaderPlayerId ?? leaderFromRoster?.id ?? null,
      leaderName: guildRow.leaderName ?? leaderFromRoster?.name ?? null,
      memberCount: members.length,
      trackedCount,
      membersSyncedAt: guildRow.membersSyncedAt ? guildRow.membersSyncedAt.toISOString() : null,
    },
    timeZone,
    generatedAt: nowIso,
    tracking: {
      since: toIso(m.tracking_since),
      lastSyncAt: toIso(lastSuccess?.finishedAt),
    },
    rate: {
      from: hasWindow ? readings.base : null,
      to: hasWindow ? readings.latest : null,
      minutes: hasWindow ? Math.round(windowMs / 60_000) : null,
    },
    periods: {
      day: { start: toIso(m.day_start) ?? nowIso },
      week: { start: toIso(m.week_start) ?? nowIso },
      month: { start: toIso(m.month_start) ?? nowIso },
    },
    summary: {
      perHour,
      activeNow,
      day: { exp: dayExp, gainers: dayGainers, levels: dayLevels },
      week: { exp: weekExp, gainers: weekGainers, levels: weekLevels },
      month: { exp: monthExp, gainers: monthGainers, levels: monthLevels },
      totalExp,
      avgLevel: members.length > 0 ? Math.round(levelSum / members.length) : 0,
      maxLevel,
      topMemberName,
      activity: {
        seen24h,
        seen1to7d,
        inactive7d,
        unknownSeen,
      },
      classes,
    },
    recentMovements,
    hours,
    members,
  };
}
