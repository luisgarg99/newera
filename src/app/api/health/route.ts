import { sql } from "drizzle-orm";
import { classifyDatabaseError, db } from "@/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await db.execute(sql`select 1`);
    return Response.json({ ok: true });
  } catch (err) {
    const kind = classifyDatabaseError(err);
    if (kind === "not_configured") {
      return Response.json(
        {
          ok: false,
          reason: "missing_database_url",
          message: "Falta conectar la base de datos (variable DATABASE_URL).",
        },
        { status: 500 },
      );
    }
    const e = err as { code?: string; cause?: { code?: string } } | null;
    return Response.json(
      {
        ok: false,
        reason: kind === "unreachable" ? "database_unreachable" : "database_error",
        message: "No se pudo consultar la base de datos. Revisa la cadena de conexión.",
        code: e?.code ?? e?.cause?.code ?? null,
      },
      { status: 500 },
    );
  }
}
