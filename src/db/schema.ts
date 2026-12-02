import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  index,
  integer,
  pgTable,
  primaryKey,
  boolean,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * Current state of every player we have ever seen in the Endora (PvP)
 * experience ranking. `rank` is null when the player was not present in the
 * most recent scan (dropped out of the top list).
 */
export const players = pgTable(
  "players",
  {
    playerId: integer("player_id").primaryKey(),
    name: text("name").notNull(),
    classId: integer("class_id").notNull().default(0),
    level: integer("level").notNull(),
    experience: bigint("experience", { mode: "number" }).notNull(),
    rank: integer("rank"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    firstTrackedAt: timestamp("first_tracked_at", { withTimezone: true }).notNull(),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
    /** Exact moment the ranking page containing this player was read. */
    observedAt: timestamp("observed_at", { withTimezone: true }),
    /** Start of the player's latest continuous play session. */
    sessionStart: timestamp("session_start", { withTimezone: true }),
  },
  (t) => [index("players_rank_idx").on(t.rank)],
);

/**
 * Every distinct `lastSeenAt` value read from the game. Consecutive values of
 * one continuous session are linked through `prevSeenAt`, so the play time in
 * any window is the sum of (seen_at - prev_seen_at) clipped to that window.
 */
export const playerPresence = pgTable(
  "player_presence",
  {
    playerId: integer("player_id").notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    prevSeenAt: timestamp("prev_seen_at", { withTimezone: true }),
    sessionStart: timestamp("session_start", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.playerId, t.seenAt] }),
    index("player_presence_seen_idx").on(t.seenAt),
  ],
);

/**
 * Experience history. A row is written only when a player's experience or
 * level changed since the previous scan, so "the last snapshot at or before
 * T" is always the player's experience at time T.
 */
export const snapshots = pgTable(
  "snapshots",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    playerId: integer("player_id").notNull(),
    experience: bigint("experience", { mode: "number" }).notNull(),
    level: integer("level").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("snapshots_player_time_idx").on(t.playerId, t.capturedAt),
    index("snapshots_time_idx").on(t.capturedAt),
  ],
);

/** Audit log of every scan of the game's ranking API. */
export const syncRuns = pgTable(
  "sync_runs",
  {
    id: serial("id").primaryKey(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    status: text("status").notNull(), // running | success | error
    playersSeen: integer("players_seen").notNull().default(0),
    playersChanged: integer("players_changed").notNull().default(0),
    error: text("error"),
  },
  (t) => [
    index("sync_runs_status_time_idx").on(t.status, t.startedAt),
    // Only one reading may be in progress at a time, across all instances.
    uniqueIndex("sync_runs_one_running_idx").on(t.status).where(sql`status = 'running'`),
  ],
);

/**
 * Calls to /api/cron, so the page can show whether the external scheduler
 * reaches it and whether its key is accepted. Only the latest ~500 are kept.
 * `result`: 'ok' | 'missing_key' | 'bad_key'
 */
export const cronCalls = pgTable(
  "cron_calls",
  {
    id: serial("id").primaryKey(),
    calledAt: timestamp("called_at", { withTimezone: true }).notNull(),
    result: text("result").notNull(),
    userAgent: text("user_agent"),
  },
  (t) => [index("cron_calls_time_idx").on(t.calledAt)],
);

/** Guilds on Endora (PvP) fetched from /api/guilds?serverId=3. */
export const guilds = pgTable("guilds", {
  guildId: integer("guild_id").primaryKey(),
  name: text("name").notNull(),
  server: text("server").notNull(),
  leaderPlayerId: integer("leader_player_id"),
  leaderName: text("leader_name"),
  memberCount: integer("member_count").notNull().default(0),
  listSyncedAt: timestamp("list_synced_at", { withTimezone: true }).notNull(),
  membersSyncedAt: timestamp("members_synced_at", { withTimezone: true }),
});

/** Roster of a guild fetched from /api/guilds/:id/members. */
export const guildMembers = pgTable(
  "guild_members",
  {
    guildId: integer("guild_id").notNull(),
    playerId: integer("player_id").notNull(),
    name: text("name").notNull(),
    role: integer("role").notNull().default(0), // 2 = Líder, 1 = Capitán, 0 = Miembro
    level: integer("level").notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.guildId, t.playerId] }),
    index("guild_members_guild_idx").on(t.guildId),
    index("guild_members_player_idx").on(t.playerId),
  ],
);

/**
 * Last known guild affiliation of every player ever seen in any Endora (PvP)
 * guild roster. Allows detecting side-switches (Guild A -> Guild B) even when
 * the player spent hours or days guildless in between.
 */
export const playerGuildState = pgTable(
  "player_guild_state",
  {
    playerId: integer("player_id").primaryKey(),
    playerName: text("player_name").notNull(),
    level: integer("level").notNull(),
    currentGuildId: integer("current_guild_id"),
    currentGuildName: text("current_guild_name"),
    previousGuildId: integer("previous_guild_id"),
    previousGuildName: text("previous_guild_name"),
    joinedAt: timestamp("joined_at", { withTimezone: true }),
    leftAt: timestamp("left_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("player_guild_state_current_idx").on(t.currentGuildId)],
);

/**
 * Log of guild joins, leaves, and side-switches (transfers between PvP guilds).
 * `eventType`: 'join' | 'leave' | 'transfer'
 * `source`: 'live' (detected by roster diff) | 'official_joined_at' (seeded from game join timestamp)
 */
export const guildMemberEvents = pgTable(
  "guild_member_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    eventType: text("event_type").notNull(),
    playerId: integer("player_id").notNull(),
    playerName: text("player_name").notNull(),
    playerLevel: integer("player_level").notNull(),
    fromGuildId: integer("from_guild_id"),
    fromGuildName: text("from_guild_name"),
    toGuildId: integer("to_guild_id"),
    toGuildName: text("to_guild_name"),
    role: integer("role").notNull().default(0),
    source: text("source").notNull().default("live"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    detectedAt: timestamp("detected_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("guild_member_events_occurred_idx").on(t.occurredAt),
    index("guild_member_events_player_idx").on(t.playerId, t.occurredAt),
    index("guild_member_events_from_idx").on(t.fromGuildId, t.occurredAt),
    index("guild_member_events_to_idx").on(t.toGuildId, t.occurredAt),
    index("guild_member_events_type_idx").on(t.eventType, t.occurredAt),
  ],
);

/** Member-count history per guild (written when member_count changes). */
export const guildPopulationSnapshots = pgTable(
  "guild_population_snapshots",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    guildId: integer("guild_id").notNull(),
    memberCount: integer("member_count").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("guild_pop_guild_time_idx").on(t.guildId, t.capturedAt),
    index("guild_pop_time_idx").on(t.capturedAt),
  ],
);

/**
 * Discord webhook configuration for the live auto-updating "Jugadores en línea"
 * panel. Stores `messageId` so each 5-minute scan edits the existing message
 * in place instead of spamming new messages in the channel.
 */
export const discordWebhooks = pgTable("discord_webhooks", {
  id: serial("id").primaryKey(),
  guildId: integer("guild_id").notNull().default(213), // 213 = NEW ERA, 0 = all server
  webhookUrl: text("webhook_url").notNull(),
  timeZone: text("time_zone").notNull().default("America/Mexico_City"),
  messageId: text("message_id"),
  passwordHash: text("password_hash"),
  enabled: boolean("enabled").notNull().default(true),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});
