/**
 * Ensures the PostgreSQL schema exists and, on hosts with a long-running
 * process (Docker, VPS, Railway...), starts the 5-minute background scan.
 *
 * Serverless hosts like Vercel have no long-running process: instances are
 * frozen between requests, so timers there are unreliable and several
 * instances would scan at once. There, readings come from /api/cron, called
 * every 5 minutes by an external scheduler.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  const { ensureDatabaseSchema } = await import("@/db/bootstrap");
  await ensureDatabaseSchema().catch((err) => {
    console.error("[grindhero] no se pudo verificar el esquema inicial", err);
  });

  if (process.env.VERCEL) return;

  const { startScheduler } = await import("@/lib/scheduler");
  startScheduler();
}
