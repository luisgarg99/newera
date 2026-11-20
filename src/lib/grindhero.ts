/**
 * Client for the public Grind Hero ranking & guilds API (the same endpoints
 * https://grindhero.online/es/ranking and /es/guilds call).
 */

export const GAME_ORIGIN = "https://grindhero.online";
export const SERVER_ID = 3;
export const SERVER_NAME = "Endora (PvP)";
export const DEFAULT_GUILD_ID = 213; // NEW ERA

/** Hard ceiling so a misbehaving API can never make us loop forever. */
const MAX_PAGES = 60;
const REQUEST_TIMEOUT_MS = 15_000;
/**
 * The site sits behind a Cloudflare burst limit of 4 requests per 10 seconds
 * (the 5th gets a 429 and a 10 s block). Spacing every outbound request across
 * the whole process by 3.35 s guarantees at most 3 requests in any 10 s window,
 * even when a guild lookup interleaves with a background ranking scan.
 */
const PAGE_INTERVAL_MS = 3_350;
const MAX_ATTEMPTS = 3;
const MAX_RATE_LIMIT_WAITS = 5;

export type RankingEntry = {
  playerId: number;
  rank: number;
  name: string;
  level: number;
  experience: number;
  classId: number;
  lastSeenAt: Date | null;
  /** When the ranking page containing this entry was read. */
  fetchedAt: Date;
};

export type GuildSummaryEntry = {
  guildId: number;
  name: string;
  server: string;
  leaderPlayerId: number | null;
  leaderName: string | null;
  memberCount: number;
};

export type GuildMemberEntry = {
  playerId: number;
  name: string;
  role: number; // 2 = Líder, 1 = Capitán, 0 = Miembro
  level: number;
  joinedAt: Date | null;
};

export type GuildRosterPayload = {
  guildId: number;
  name: string;
  totalMembers: number;
  members: GuildMemberEntry[];
};

export class GuildNotFoundError extends Error {
  constructor(guildId: number) {
    super(`El gremio #${guildId} no existe en Grind Hero.`);
    this.name = "GuildNotFoundError";
  }
}

export type RequestPriority = "high" | "low";

type PacerState = {
  high: Array<() => void>;
  low: Array<() => void>;
  draining: boolean;
  nextAllowedAt: number;
};

const globalForPacer = globalThis as typeof globalThis & {
  __grindHeroPacerState?: PacerState;
};

function getPacerState(): PacerState {
  if (!globalForPacer.__grindHeroPacerState) {
    globalForPacer.__grindHeroPacerState = {
      high: [],
      low: [],
      draining: false,
      nextAllowedAt: 0,
    };
  }
  return globalForPacer.__grindHeroPacerState;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function drainPacerQueue(): Promise<void> {
  const state = getPacerState();
  if (state.draining) return;
  state.draining = true;
  try {
    while (state.high.length > 0 || state.low.length > 0) {
      const waitMs = state.nextAllowedAt - Date.now();
      if (waitMs > 0) await sleep(waitMs);
      const next = state.high.shift() ?? state.low.shift();
      if (!next) break;
      state.nextAllowedAt = Date.now() + PAGE_INTERVAL_MS;
      next();
    }
  } finally {
    state.draining = false;
  }
}

/**
 * Serializes slot acquisition across the whole Node process. High-priority
 * requests (5-minute EXP/h ranking scans and direct user clicks) always jump
 * ahead of low-priority background guild roster crawls.
 */
function acquireRequestSlot(priority: RequestPriority = "high"): Promise<void> {
  const state = getPacerState();
  return new Promise<void>((resolve) => {
    if (priority === "low") state.low.push(resolve);
    else state.high.push(resolve);
    void drainPacerQueue();
  });
}

function pushBackoffWindow(waitMs: number) {
  const state = getPacerState();
  const until = Date.now() + waitMs;
  if (until > state.nextAllowedAt) {
    state.nextAllowedAt = until;
  }
}

async function pacedGetJson(
  path: string,
  options?: { allow404?: boolean; priority?: RequestPriority },
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const url = `${GAME_ORIGIN}${path}`;
  let lastError: unknown;
  let rateLimitWaits = 0;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    await acquireRequestSlot(options?.priority ?? "high");
    try {
      const res = await fetch(url, {
        headers: {
          Accept: "application/json",
          "X-Language": "es",
          "User-Agent": "Mozilla/5.0 (compatible; GrindHeroExpTracker/1.0)",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (res.status === 429) {
        const reset = Number(res.headers.get("retry-after") ?? res.headers.get("x-ratelimit-reset"));
        const waitSeconds = Number.isFinite(reset) && reset > 0 ? Math.min(reset, 60) : 10;
        lastError = new Error("Grind Hero está limitando las consultas (429)");
        if (++rateLimitWaits > MAX_RATE_LIMIT_WAITS) break;
        const waitMs = (waitSeconds + 1) * 1000;
        pushBackoffWindow(waitMs);
        console.warn(`[grindhero] 429 en ${path}; esperando ${waitSeconds + 1}s`);
        await sleep(waitMs);
        attempt--;
        continue;
      }

      if (res.status === 404 && options?.allow404) {
        return { status: 404, body: null };
      }

      if (!res.ok) throw new Error(`La API de Grind Hero respondió ${res.status}`);

      const json = (await res.json()) as unknown;
      if (!json || typeof json !== "object") {
        throw new Error("Respuesta inesperada de la API de Grind Hero");
      }
      return { status: res.status, body: json as Record<string, unknown> };
    } catch (err) {
      lastError = err;
      if (attempt < MAX_ATTEMPTS) await sleep(600 * attempt);
    }
  }

  throw lastError instanceof Error ? lastError : new Error("No se pudo contactar con Grind Hero");
}

function parseEntry(raw: unknown): Omit<RankingEntry, "fetchedAt"> | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;

  const playerId = Number(r.playerId);
  const experience = Number(r.experience);
  const level = Number(r.level);
  const rank = Number(r.rank);
  const name = typeof r.name === "string" ? r.name.trim() : "";

  if (!Number.isInteger(playerId) || playerId <= 0) return null;
  if (!Number.isSafeInteger(experience) || experience < 0) return null;
  if (!Number.isInteger(level) || !Number.isInteger(rank) || !name) return null;

  const classId = Number(r.playerClassId);
  const seen = typeof r.lastSeenAt === "string" ? new Date(r.lastSeenAt) : null;

  return {
    playerId,
    rank,
    name,
    level,
    experience,
    classId: Number.isInteger(classId) && classId >= 0 && classId <= 17 ? classId : 0,
    lastSeenAt: seen && Number.isFinite(seen.getTime()) ? seen : null,
  };
}

function clampTotalPages(raw: unknown): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? Math.min(n, MAX_PAGES) : 1;
}

async function fetchRankingPage(
  page: number,
): Promise<{ entries: RankingEntry[]; totalPages: number }> {
  const { body } = await pacedGetJson(
    `/api/ranking?serverId=${SERVER_ID}&type=experience&page=${page}`,
  );
  const fetchedAt = new Date();
  if (!body || !Array.isArray(body.items)) {
    throw new Error("Respuesta inesperada de la API de Grind Hero");
  }
  const entries = body.items
    .map(parseEntry)
    .filter((e): e is Omit<RankingEntry, "fetchedAt"> => e !== null)
    .map((e) => ({ ...e, fetchedAt }));
  return { entries, totalPages: clampTotalPages(body.totalPages) };
}

/**
 * A normal scan takes ~70 s. One that runs far longer was frozen mid-way
 * (e.g. the host was suspended): its pages would mix readings hours apart
 * under a single timestamp, so it is discarded instead of stored.
 */
const MAX_SCAN_MS = 4 * 60_000;

function assertScanNotStale(startedAt: number) {
  if (Date.now() - startedAt > MAX_SCAN_MS) {
    throw new Error(
      "La lectura del ranking se interrumpió demasiado tiempo (posible pausa del servidor); se descarta para no mezclar datos de horas distintas",
    );
  }
}

/**
 * Downloads the complete experience ranking of the PvP server, one paced
 * request at a time. Throws if any page cannot be fetched: a partial scan
 * would look like players vanishing.
 */
export async function fetchFullRanking(
  onProgress?: (page: number, totalPages: number) => void,
): Promise<RankingEntry[]> {
  const scanStartedAt = Date.now();
  const first = await fetchRankingPage(1);
  assertScanNotStale(scanStartedAt);
  onProgress?.(1, first.totalPages);

  const byId = new Map<number, RankingEntry>();
  const add = (entries: RankingEntry[]) => {
    for (const e of entries) {
      if (!byId.has(e.playerId)) byId.set(e.playerId, e);
    }
  };
  add(first.entries);

  for (let page = 2; page <= first.totalPages; page++) {
    const { entries } = await fetchRankingPage(page);
    assertScanNotStale(scanStartedAt);
    onProgress?.(page, first.totalPages);
    if (entries.length === 0) break;
    add(entries);
  }

  if (byId.size === 0) throw new Error("La API de Grind Hero devolvió un ranking vacío");
  return [...byId.values()];
}

function parseGuildSummary(raw: unknown): GuildSummaryEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const guildId = Number(r.id);
  const name = typeof r.name === "string" ? r.name.trim() : "";
  const server = typeof r.server === "string" ? r.server.trim() : SERVER_NAME;
  const leaderPlayerId = Number(r.leaderPlayerId);
  const leaderName = typeof r.leaderName === "string" ? r.leaderName.trim() : null;
  const memberCount = Number(r.memberCount);

  if (!Number.isInteger(guildId) || guildId <= 0 || !name) return null;
  return {
    guildId,
    name,
    server,
    leaderPlayerId: Number.isInteger(leaderPlayerId) && leaderPlayerId > 0 ? leaderPlayerId : null,
    leaderName: leaderName || null,
    memberCount: Number.isInteger(memberCount) && memberCount >= 0 ? memberCount : 0,
  };
}

/** Downloads all guilds on Endora (PvP) (/api/guilds?serverId=3). */
export async function fetchPvpGuilds(
  options?: { priority?: RequestPriority },
): Promise<GuildSummaryEntry[]> {
  const byId = new Map<number, GuildSummaryEntry>();

  const fetchGuildPage = async (page: number) => {
    const { body } = await pacedGetJson(
      `/api/guilds?serverId=${SERVER_ID}&page=${page}`,
      { priority: options?.priority },
    );
    if (!body || !Array.isArray(body.items)) {
      throw new Error("Respuesta inesperada al consultar los gremios");
    }
    const items = body.items
      .map(parseGuildSummary)
      .filter((g): g is GuildSummaryEntry => g !== null);
    return { items, totalPages: clampTotalPages(body.totalPages) };
  };

  const first = await fetchGuildPage(1);
  for (const g of first.items) byId.set(g.guildId, g);

  for (let page = 2; page <= first.totalPages; page++) {
    const { items } = await fetchGuildPage(page);
    if (items.length === 0) break;
    for (const g of items) {
      if (!byId.has(g.guildId)) byId.set(g.guildId, g);
    }
  }

  return [...byId.values()];
}

function parseGuildMember(raw: unknown): GuildMemberEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const playerId = Number(r.playerId);
  const name = typeof r.name === "string" ? r.name.trim() : "";
  const role = Number(r.role);
  const level = Number(r.level);
  const joined = typeof r.joinedAt === "string" ? new Date(r.joinedAt) : null;

  if (!Number.isInteger(playerId) || playerId <= 0 || !name || !Number.isInteger(level)) {
    return null;
  }

  return {
    playerId,
    name,
    role: role === 2 || role === 1 ? role : 0,
    level,
    joinedAt: joined && Number.isFinite(joined.getTime()) ? joined : null,
  };
}

/** Downloads the complete member roster of a single guild (/api/guilds/:id/members). */
export async function fetchGuildRoster(
  guildId: number,
  options?: { priority?: RequestPriority },
): Promise<GuildRosterPayload> {
  const fetchMemberPage = async (page: number) => {
    const { status, body } = await pacedGetJson(`/api/guilds/${guildId}/members?page=${page}`, {
      allow404: true,
      priority: options?.priority,
    });
    if (status === 404 || !body) throw new GuildNotFoundError(guildId);
    if (!Array.isArray(body.items) || !body.guild || typeof body.guild !== "object") {
      throw new Error("Respuesta inesperada al consultar los miembros del gremio");
    }
    const g = body.guild as Record<string, unknown>;
    const name = typeof g.name === "string" ? g.name.trim() : `Gremio #${guildId}`;
    const totalMembers = Number(g.totalMembers ?? body.totalRecords ?? 0);
    const items = body.items
      .map(parseGuildMember)
      .filter((m): m is GuildMemberEntry => m !== null);
    return {
      name,
      totalMembers: Number.isInteger(totalMembers) && totalMembers >= 0 ? totalMembers : items.length,
      items,
      totalPages: clampTotalPages(body.totalPages),
    };
  };

  const first = await fetchMemberPage(1);
  const byId = new Map<number, GuildMemberEntry>();
  for (const m of first.items) byId.set(m.playerId, m);

  for (let page = 2; page <= first.totalPages; page++) {
    const { items } = await fetchMemberPage(page);
    if (items.length === 0) break;
    for (const m of items) {
      if (!byId.has(m.playerId)) byId.set(m.playerId, m);
    }
  }

  return {
    guildId,
    name: first.name,
    totalMembers: byId.size || first.totalMembers,
    members: [...byId.values()],
  };
}
