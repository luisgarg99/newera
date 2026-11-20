import { after } from "next/server";

/**
 * Runs work after the response has been sent. Inside a request, `after`
 * keeps serverless functions (Vercel) alive until the task finishes; outside
 * a request (the long-running scheduler) the task simply runs detached.
 */
export function runInBackground(task: () => Promise<unknown>): void {
  const run = async () => {
    try {
      await task();
    } catch (err) {
      console.warn("[grindhero] tarea en segundo plano falló", err);
    }
  };

  try {
    after(run);
  } catch {
    void run();
  }
}
