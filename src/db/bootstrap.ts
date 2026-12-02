import { sql } from "drizzle-orm";
import { db } from "@/db";

const globalForBootstrap = globalThis as typeof globalThis & {
  __grindHeroSchemaReady?: Promise<void> | null;
};

/**
 * Ensures all tables and indexes exist when deploying to a fresh PostgreSQL
 * database (Railway, Render, Docker, VPS, etc.), even if `drizzle-kit push`
 * has not been run manually yet.
 */
export function ensureDatabaseSchema(): Promise<void> {
  if (globalForBootstrap.__grindHeroSchemaReady) {
    return globalForBootstrap.__grindHeroSchemaReady;
  }

  const run = (async () => {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS players (
        player_id integer PRIMARY KEY,
        name text NOT NULL,
        class_id integer NOT NULL DEFAULT 0,
        level integer NOT NULL,
        experience bigint NOT NULL,
        rank integer,
        last_seen_at timestamptz,
        first_tracked_at timestamptz NOT NULL,
        synced_at timestamptz NOT NULL,
        observed_at timestamptz,
        session_start timestamptz
      );
      ALTER TABLE players ADD COLUMN IF NOT EXISTS observed_at timestamptz;
      ALTER TABLE players ADD COLUMN IF NOT EXISTS session_start timestamptz;
      CREATE INDEX IF NOT EXISTS players_rank_idx ON players (rank);

      CREATE TABLE IF NOT EXISTS player_presence (
        player_id integer NOT NULL,
        seen_at timestamptz NOT NULL,
        observed_at timestamptz NOT NULL,
        prev_seen_at timestamptz,
        session_start timestamptz NOT NULL,
        CONSTRAINT player_presence_player_id_seen_at_pk PRIMARY KEY (player_id, seen_at)
      );
      CREATE INDEX IF NOT EXISTS player_presence_seen_idx ON player_presence (seen_at);

      -- Baseline: the last known "seen" moment of every ranked player, so the
      -- first scan after deploy can already link sessions to it.
      INSERT INTO player_presence (player_id, seen_at, observed_at, prev_seen_at, session_start)
      SELECT player_id, last_seen_at, now(), NULL, last_seen_at
      FROM players
      WHERE rank IS NOT NULL
        AND last_seen_at IS NOT NULL
        AND last_seen_at >= now() - interval '35 days'
      ON CONFLICT DO NOTHING;

      CREATE TABLE IF NOT EXISTS snapshots (
        id bigserial PRIMARY KEY,
        player_id integer NOT NULL,
        experience bigint NOT NULL,
        level integer NOT NULL,
        captured_at timestamptz NOT NULL
      );
      CREATE INDEX IF NOT EXISTS snapshots_player_time_idx ON snapshots (player_id, captured_at);
      CREATE INDEX IF NOT EXISTS snapshots_time_idx ON snapshots (captured_at);

      CREATE TABLE IF NOT EXISTS sync_runs (
        id serial PRIMARY KEY,
        started_at timestamptz NOT NULL,
        finished_at timestamptz,
        status text NOT NULL,
        players_seen integer NOT NULL DEFAULT 0,
        players_changed integer NOT NULL DEFAULT 0,
        error text
      );
      CREATE INDEX IF NOT EXISTS sync_runs_status_time_idx ON sync_runs (status, started_at);
      UPDATE sync_runs
         SET status = 'error', finished_at = now(), error = 'Interrumpida: el servidor se detuvo a mitad de la lectura'
       WHERE status = 'running'
         AND id <> (SELECT max(id) FROM sync_runs WHERE status = 'running');
      CREATE UNIQUE INDEX IF NOT EXISTS sync_runs_one_running_idx ON sync_runs (status) WHERE status = 'running';

      CREATE TABLE IF NOT EXISTS cron_calls (
        id serial PRIMARY KEY,
        called_at timestamptz NOT NULL,
        result text NOT NULL,
        user_agent text
      );
      CREATE INDEX IF NOT EXISTS cron_calls_time_idx ON cron_calls (called_at);

      CREATE TABLE IF NOT EXISTS guilds (
        guild_id integer PRIMARY KEY,
        name text NOT NULL,
        server text NOT NULL,
        leader_player_id integer,
        leader_name text,
        member_count integer NOT NULL DEFAULT 0,
        list_synced_at timestamptz NOT NULL,
        members_synced_at timestamptz
      );

      CREATE TABLE IF NOT EXISTS guild_members (
        guild_id integer NOT NULL,
        player_id integer NOT NULL,
        name text NOT NULL,
        role integer NOT NULL DEFAULT 0,
        level integer NOT NULL,
        joined_at timestamptz,
        synced_at timestamptz NOT NULL,
        CONSTRAINT guild_members_guild_id_player_id_pk PRIMARY KEY (guild_id, player_id)
      );
      CREATE INDEX IF NOT EXISTS guild_members_guild_idx ON guild_members (guild_id);
      CREATE INDEX IF NOT EXISTS guild_members_player_idx ON guild_members (player_id);

      CREATE TABLE IF NOT EXISTS player_guild_state (
        player_id integer PRIMARY KEY,
        player_name text NOT NULL,
        level integer NOT NULL,
        current_guild_id integer,
        current_guild_name text,
        previous_guild_id integer,
        previous_guild_name text,
        joined_at timestamptz,
        left_at timestamptz,
        updated_at timestamptz NOT NULL
      );
      CREATE INDEX IF NOT EXISTS player_guild_state_current_idx ON player_guild_state (current_guild_id);

      CREATE TABLE IF NOT EXISTS guild_member_events (
        id bigserial PRIMARY KEY,
        event_type text NOT NULL,
        player_id integer NOT NULL,
        player_name text NOT NULL,
        player_level integer NOT NULL,
        from_guild_id integer,
        from_guild_name text,
        to_guild_id integer,
        to_guild_name text,
        role integer NOT NULL DEFAULT 0,
        source text NOT NULL DEFAULT 'live',
        occurred_at timestamptz NOT NULL,
        detected_at timestamptz NOT NULL
      );
      CREATE INDEX IF NOT EXISTS guild_member_events_occurred_idx ON guild_member_events (occurred_at);
      CREATE INDEX IF NOT EXISTS guild_member_events_player_idx ON guild_member_events (player_id, occurred_at);
      CREATE INDEX IF NOT EXISTS guild_member_events_from_idx ON guild_member_events (from_guild_id, occurred_at);
      CREATE INDEX IF NOT EXISTS guild_member_events_to_idx ON guild_member_events (to_guild_id, occurred_at);
      CREATE INDEX IF NOT EXISTS guild_member_events_type_idx ON guild_member_events (event_type, occurred_at);

      CREATE TABLE IF NOT EXISTS guild_population_snapshots (
        id bigserial PRIMARY KEY,
        guild_id integer NOT NULL,
        member_count integer NOT NULL,
        captured_at timestamptz NOT NULL
      );
      CREATE INDEX IF NOT EXISTS guild_pop_guild_time_idx ON guild_population_snapshots (guild_id, captured_at);
      CREATE INDEX IF NOT EXISTS guild_pop_time_idx ON guild_population_snapshots (captured_at);

      CREATE TABLE IF NOT EXISTS discord_webhooks (
        id serial PRIMARY KEY,
        guild_id integer NOT NULL DEFAULT 213,
        webhook_url text NOT NULL,
        time_zone text NOT NULL DEFAULT 'America/Mexico_City',
        message_id text,
        password_hash text,
        enabled boolean NOT NULL DEFAULT true,
        last_sent_at timestamptz,
        last_error text,
        updated_at timestamptz NOT NULL
      );
      ALTER TABLE discord_webhooks ADD COLUMN IF NOT EXISTS password_hash text;
    `);
  })().catch((err) => {
    globalForBootstrap.__grindHeroSchemaReady = null;
    throw err;
  });

  globalForBootstrap.__grindHeroSchemaReady = run;
  return run;
}
