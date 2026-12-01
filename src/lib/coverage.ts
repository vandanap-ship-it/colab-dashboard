// Self-service coverage calendar — the data layer.
//
// Answers, for one contractor (or all), "which days this month got the three
// daily surfaces logged": MANPOWER, PROGRESS, and at least one PHOTO on that
// day's progress. A day is:
//   green  = all three present
//   orange = one or two present (partial)
//   red    = nothing logged
//   future = after today (IST) — not expected yet
//
// Bucketing MIRRORS scripts/coverage-by-contractor.ts (the Tuesday report's
// backend) exactly, so the on-phone calendar and the weekly report never
// disagree: progress + photos bucket by the IST calendar day of ProgressEntry
// .date; manpower buckets by the UTC day of ManpowerEntry.entryDate (stored at
// 00:00 UTC, day-precision — the two agree for midnight-UTC values).
//
// Read-only aggregation over existing tables. No new schema.

import { prisma } from "@/lib/prisma";
import { istDayString } from "@/lib/istDay";
import { canAccessModule, hasFullAccess, MODULES } from "@/lib/modules";
import { AMANVANA_COVERAGE_CARETAKERS } from "@/lib/projects/amanvana";

export type DayState = "green" | "orange" | "red" | "future";

export interface DayCoverage {
  day: string; // YYYY-MM-DD (IST calendar day)
  dow: number; // 0=Sun .. 6=Sat
  manpower: boolean;
  progress: boolean;
  photo: boolean;
  score: number; // 0..3
  state: DayState;
}

export interface MonthCoverage {
  month: string; // YYYY-MM
  today: string; // IST today, YYYY-MM-DD
  scopeLabel: string; // "Abraham Thomas" | "Elegant Constructions" | "All contractors"
  contractorName: string | null; // null = all contractors
  days: DayCoverage[];
  counts: { green: number; orange: number; red: number; attention: number };
}

export type CoverageScope =
  | { mode: "none" }
  | { mode: "all" }
  | { mode: "contractor"; contractorName: string };

/**
 * Decide what a user may see on the coverage calendar:
 *   - no PROGRESS module access (SAFETY/QA-only contractors) -> "none"
 *   - a mapped caretaker planner                             -> their contractor
 *   - full-access internal staff (admin / overseer planners) -> "all"
 *   - a scoped external user tied to a contractor            -> that contractor
 *   - anyone else                                            -> "none"
 */
export function resolveCoverageScope(user: {
  username?: string | null;
  modules?: string | null;
  contractorId?: string | null;
  contractorName?: string | null;
}): CoverageScope {
  if (!canAccessModule(user.modules, MODULES.PROGRESS)) return { mode: "none" };

  const mapped = AMANVANA_COVERAGE_CARETAKERS[(user.username ?? "").toLowerCase()];
  if (mapped) return { mode: "contractor", contractorName: mapped };

  if (hasFullAccess(user.modules)) return { mode: "all" };

  // A scoped external user who logs progress for their own contractor.
  if (user.contractorId && user.contractorName) {
    return { mode: "contractor", contractorName: user.contractorName };
  }
  return { mode: "none" };
}

const MONTH_RE = /^\d{4}-\d{2}$/;

/**
 * Compute a month's coverage for one contractor (by name) or all contractors.
 * `month` is YYYY-MM (defaults to the current IST month). A `contractorName`
 * that doesn't exist on the project scopes to nothing (every day red) rather
 * than silently widening to all.
 */
export async function computeMonthCoverage(opts: {
  projectId: string;
  month?: string;
  contractorName?: string | null;
}): Promise<MonthCoverage> {
  const { projectId } = opts;
  const month = opts.month && MONTH_RE.test(opts.month) ? opts.month : istDayString().slice(0, 7);
  const [y, m] = month.split("-").map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 1)); // exclusive
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const today = istDayString();

  // Resolve contractor id by NAME (ids differ per environment — see amanvana.ts).
  let contractorId: string | null = null;
  let scopeLabel = "All contractors";
  let contractorName: string | null = null;
  if (opts.contractorName) {
    const c = await prisma.contractor.findFirst({
      where: { projectId, name: opts.contractorName },
      select: { id: true, name: true },
    });
    // Sentinel id matches no rows -> every day reads red, never a silent widen.
    contractorId = c?.id ?? "__no_such_contractor__";
    scopeLabel = c?.name ?? opts.contractorName;
    contractorName = c?.name ?? opts.contractorName;
  }

  const [progress, manpower] = await Promise.all([
    prisma.progressEntry.findMany({
      where: {
        projectId,
        status: "PUBLISHED",
        deletedAt: null,
        date: { gte: start, lt: end },
        ...(contractorId ? { contractorId } : {}),
      },
      select: { date: true, _count: { select: { photos: true } } },
    }),
    prisma.manpowerEntry.findMany({
      where: {
        projectId,
        deletedAt: null,
        entryDate: { gte: start, lt: end },
        ...(contractorId ? { contractorId } : {}),
      },
      select: { entryDate: true },
    }),
  ]);

  interface Bucket { prog: number; photos: number; man: number }
  const byDay = new Map<string, Bucket>();
  const slot = (k: string): Bucket => {
    let b = byDay.get(k);
    if (!b) { b = { prog: 0, photos: 0, man: 0 }; byDay.set(k, b); }
    return b;
  };
  for (const p of progress) {
    const b = slot(istDayString(p.date));
    b.prog += 1;
    b.photos += p._count.photos;
  }
  for (const e of manpower) {
    const b = slot(e.entryDate.toISOString().slice(0, 10));
    b.man += 1;
  }

  const days: DayCoverage[] = [];
  const counts = { green: 0, orange: 0, red: 0, attention: 0 };
  for (let d = 1; d <= daysInMonth; d++) {
    const day = `${month}-${String(d).padStart(2, "0")}`;
    const dow = new Date(`${day}T00:00:00.000Z`).getUTCDay();
    const b = byDay.get(day) ?? { prog: 0, photos: 0, man: 0 };
    const manpower_ = b.man > 0;
    const progress_ = b.prog > 0;
    const photo_ = b.photos > 0;
    const score = (manpower_ ? 1 : 0) + (progress_ ? 1 : 0) + (photo_ ? 1 : 0);

    let state: DayState;
    if (day > today) state = "future";
    else if (score === 3) state = "green";
    else if (score === 0) state = "red";
    else state = "orange";

    if (state !== "future") {
      if (state === "green") counts.green += 1;
      else if (state === "orange") counts.orange += 1;
      else counts.red += 1;
      if (state !== "green") counts.attention += 1;
    }

    days.push({ day, dow, manpower: manpower_, progress: progress_, photo: photo_, score, state });
  }

  return { month, today, scopeLabel, contractorName, days, counts };
}
