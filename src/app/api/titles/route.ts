import { getTitlesCatalog } from "@/lib/titles";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await getTitlesCatalog();
    return Response.json(data, {
      headers: { "Cache-Control": "public, max-age=300, stale-while-revalidate=3600" },
    });
  } catch (err) {
    console.error("[grindhero] GET /api/titles", err);
    return Response.json(
      { error: "No se pudo cargar el catálogo de títulos." },
      { status: 500 },
    );
  }
}
