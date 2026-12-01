import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resolveCoverageScope, computeMonthCoverage } from "@/lib/coverage";
import { AMANVANA_CONTRACTORS } from "@/lib/projects/amanvana";

// Uses auth() (cookies) + live DB reads, so it's dynamic. Route Handlers are
// not cached by default in this Next.js; we still emit no-store so no browser /
// edge / proxy holds a stale coverage snapshot after a backfill (same reason as
// /activities/picker — admin-visible read route that can change via backfills).
export const dynamic = "force-dynamic";

/**
 * Month coverage for the mobile coverage calendar.
 *   ?month=YYYY-MM   — defaults to the current IST month
 *   ?contractor=abraham|elegant|all  — honoured only for "all"-scope overseers;
 *                                       scoped caretakers are forced to theirs.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id: projectId } = await params;

  // contractorId/name only matter for scoped external users; the caretaker
  // planners have no tie. One small lookup keeps the scope decision correct.
  const me = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { contractorId: true, contractor: { select: { name: true } } },
  });

  const scope = resolveCoverageScope({
    username: session.user.username,
    modules: session.user.modules,
    contractorId: me?.contractorId ?? null,
    contractorName: me?.contractor?.name ?? null,
  });

  if (scope.mode === "none") {
    return NextResponse.json(
      { error: "Coverage calendar not available for this user" },
      { status: 403, headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  }

  const url = new URL(req.url);
  const month = url.searchParams.get("month") ?? undefined;

  // Scoped users are pinned to their contractor; overseers may switch.
  let contractorName: string | null = null;
  if (scope.mode === "contractor") {
    contractorName = scope.contractorName;
  } else {
    const c = (url.searchParams.get("contractor") ?? "all").toLowerCase();
    if (c === "abraham") contractorName = AMANVANA_CONTRACTORS.abraham;
    else if (c === "elegant") contractorName = AMANVANA_CONTRACTORS.elegant;
    else contractorName = null; // all contractors
  }

  const data = await computeMonthCoverage({ projectId, month, contractorName });

  return NextResponse.json(
    { ...data, scopeMode: scope.mode },
    { headers: { "Cache-Control": "no-store, max-age=0" } },
  );
}
