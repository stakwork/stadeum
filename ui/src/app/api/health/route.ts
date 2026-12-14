import { db } from "@/lib/db";
import { health as strutHealth } from "@/lib/strut/client";

/**
 * The container's healthcheck (stack/stadeum.yml): serving, and the database
 * answers. With `?strut=1`, also checks that strut answers `/health` — used
 * by framed app recovery (`CannotOpen`) to wait until the server is back
 * before refreshing the page.
 */
export const dynamic = "force-dynamic";

const STRUT_HEALTH_TIMEOUT_MS = 3_000;

export async function GET(req?: Request) {
  try {
    await db.$queryRaw`SELECT 1`;
    if (req && new URL(req.url).searchParams.get("strut") === "1") {
      const s = await strutHealth(STRUT_HEALTH_TIMEOUT_MS);
      if (!s.ok) return Response.json({ ok: false }, { status: 503 });
    }
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
