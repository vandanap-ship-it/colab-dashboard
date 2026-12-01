"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { CalendarDays, X, ChevronLeft, ChevronRight, Check, Plus } from "lucide-react";
import type { MonthCoverage, DayCoverage, DayState } from "@/lib/coverage";

/**
 * Self-service coverage calendar — a floating button on every mobile page that
 * opens a month grid colour-coding each day by whether that day's three daily
 * surfaces were logged (manpower + progress + a photo). Lets the site-data
 * caretaker self-check "which days did I update" without the planner chasing
 * them. Scope + colours + counts come from /api/projects/[id]/coverage; the
 * current month is handed in as `initial` so the badge and first open are
 * instant and always fresh (recomputed server-side on every page load).
 *
 * Net-new vs Colab (additive — no parity conflict). Backed by the same data as
 * the weekly Tuesday coverage report, so the two never disagree.
 */

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const WD = ["S", "M", "T", "W", "T", "F", "S"];

// Status palette — matches the approved mock. Green = all three; orange-deep =
// 1 of 3; orange-soft = 2 of 3; red = nothing. Future days are a quiet outline.
const STATE_STYLE: Record<Exclude<DayState, "future">, { bg: string; ink: string }> = {
  green: { bg: "#566A2E", ink: "#FFFEF8" },
  orange: { bg: "#D39A2B", ink: "#241C06" }, // overridden to soft for score 2
  red: { bg: "#A6382D", ink: "#FFFEF8" },
};
const ORANGE_SOFT = { bg: "#E7C77E", ink: "#241C06" };
const NAVY = "#161926";
const FERROUS = "#965532";

function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}
function prevMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}
function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}
function dayNum(day: string): number {
  return Number(day.slice(8, 10));
}
function prettyDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const dow = new Date(`${day}T00:00:00.000Z`).getUTCDay();
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  return `${names[dow]}, ${d} ${MONTHS[m - 1]}`;
}

type ContractorParam = "all" | "abraham" | "elegant";

// Routes where the FAB hides — the create/edit forms, whose own footer button
// the FAB would cover (same list QuickAddFab uses).
const HIDE_ON = [
  "/permit/new", "/inspection/new", "/inspection/edit/", "/progress/new",
  "/hindrance/new", "/concern/new", "/issue/new", "/manpower/new", "/induction/new",
];

export default function CoverageFab({
  projectId,
  initial,
  canSwitch,
}: {
  projectId: string;
  initial: MonthCoverage;
  canSwitch: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<MonthCoverage>(initial);
  const [month, setMonth] = useState<string>(initial.month);
  const [contractor, setContractor] = useState<ContractorParam>("all");
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(initial.today);

  const thisMonth = initial.today.slice(0, 7);

  // Lock body scroll while the sheet is open (don't let the page slide behind).
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  // Escape closes.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const load = useCallback(
    async (nextMonthStr: string, nextContractor: ContractorParam) => {
      setLoading(true);
      try {
        const qs = new URLSearchParams({ month: nextMonthStr });
        if (canSwitch) qs.set("contractor", nextContractor);
        const res = await fetch(`/api/projects/${projectId}/coverage?${qs.toString()}`, {
          cache: "no-store",
        });
        if (!res.ok) throw new Error(`coverage ${res.status}`);
        const json: MonthCoverage = await res.json();
        setData(json);
        setMonth(nextMonthStr);
        setContractor(nextContractor);
        setSelected(null);
      } catch {
        // Keep the last good view; nothing destructive to recover.
      } finally {
        setLoading(false);
      }
    },
    [projectId, canSwitch],
  );

  const pathname = usePathname() ?? "";
  if (HIDE_ON.some((p) => pathname.includes(p))) return null;

  const attention = data.counts.attention;
  const selectedDay: DayCoverage | null = selected
    ? data.days.find((d) => d.day === selected) ?? null
    : null;

  const leadingBlanks = data.days.length > 0 ? data.days[0].dow : 0;

  return (
    <>
      {/* Floating button — navy circle, white calendar, red count badge. */}
      <button
        type="button"
        aria-label={
          attention > 0
            ? `${attention} days need attention this month — open coverage calendar`
            : "Open coverage calendar"
        }
        onClick={() => setOpen(true)}
        className="fixed right-4 bottom-14 z-30 w-14 h-14 rounded-full flex items-center justify-center active:scale-95 transition-transform"
        style={{
          background: NAVY,
          color: "#FFFEF8",
          marginBottom: "env(safe-area-inset-bottom)",
          boxShadow: "0 10px 24px rgba(22, 25, 38, 0.30), 0 4px 8px rgba(28, 25, 23, 0.12)",
        }}
      >
        <CalendarDays className="w-6 h-6" strokeWidth={1.8} />
        {attention > 0 && (
          <span
            className="absolute -top-1.5 -right-1.5 min-w-[22px] h-[22px] px-1 rounded-full text-[11px] font-bold flex items-center justify-center tabular-nums"
            style={{ background: "#A6382D", color: "#FFFEF8", border: "2px solid #FFFAF0" }}
          >
            {attention > 99 ? "99+" : attention}
          </span>
        )}
      </button>

      {open && (
        <>
          {/* Scrim */}
          <button
            type="button"
            aria-label="Close coverage calendar"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-30"
            style={{ background: "rgba(22,25,38,0.45)", backdropFilter: "blur(2px)" }}
          />
          {/* Sheet */}
          <div
            role="dialog"
            aria-label="Coverage calendar"
            className="fixed left-1/2 -translate-x-1/2 bottom-0 max-w-md w-full z-40 rounded-t-3xl bg-ivory border-t border-sandstone-100 flex flex-col"
            style={{
              maxHeight: "88vh",
              boxShadow: "0 -12px 32px rgba(22, 25, 38, 0.20)",
            }}
          >
            <div className="pt-3 flex justify-center shrink-0">
              <span aria-hidden className="w-10 h-1 rounded-full bg-sandstone-200" />
            </div>

            {/* Header: scope + month nav */}
            <div className="px-5 pt-3 pb-3 shrink-0">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-3">
                    My daily coverage
                  </p>
                  <h2 className="font-serif text-[22px] leading-tight text-ink mt-0.5 truncate">
                    {data.scopeLabel}
                  </h2>
                </div>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setOpen(false)}
                  className="shrink-0 w-9 h-9 rounded-full border border-sandstone-200 flex items-center justify-center text-ink-2 active:scale-95"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Overseer contractor switch */}
              {canSwitch && (
                <div className="mt-3 flex gap-1.5">
                  {([
                    ["all", "All"],
                    ["abraham", "Abraham"],
                    ["elegant", "Elegant"],
                  ] as [ContractorParam, string][]).map(([key, label]) => {
                    const active = contractor === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => { if (!active) load(month, key); }}
                        className={`px-3 h-8 rounded-full text-[13px] font-medium transition-colors ${
                          active
                            ? "bg-ink text-cream"
                            : "border border-sandstone-200 text-ink-2"
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Month nav */}
              <div className="mt-3 flex items-center justify-between">
                <button
                  type="button"
                  aria-label="Previous month"
                  onClick={() => load(prevMonth(month), contractor)}
                  className="w-9 h-9 rounded-full border border-sandstone-200 flex items-center justify-center text-ink-2 active:scale-95"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <span className="font-serif text-[17px] text-ink">
                  {monthLabel(month)}
                </span>
                <button
                  type="button"
                  aria-label="Next month"
                  disabled={month >= thisMonth}
                  onClick={() => load(nextMonth(month), contractor)}
                  className="w-9 h-9 rounded-full border border-sandstone-200 flex items-center justify-center text-ink-2 active:scale-95 disabled:opacity-30"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Scrollable body */}
            <div className="px-5 pb-5 overflow-y-auto" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 24px)" }}>
              {/* Summary tiles */}
              <div className="grid grid-cols-3 gap-2">
                {[
                  { n: data.counts.green, label: "All logged", bg: "#566A2E", ink: "#FFFEF8" },
                  { n: data.counts.orange, label: "Partial", bg: "#D39A2B", ink: "#241C06" },
                  { n: data.counts.red, label: "Nothing", bg: "#A6382D", ink: "#FFFEF8" },
                ].map((t) => (
                  <div key={t.label} className="rounded-2xl px-3 py-2.5" style={{ background: t.bg, color: t.ink }}>
                    <div className="font-serif text-[24px] leading-none tabular-nums">{t.n}</div>
                    <div className="text-[11px] mt-1 opacity-90">{t.label}</div>
                  </div>
                ))}
              </div>

              {/* Weekday header */}
              <div className="grid grid-cols-7 gap-1.5 mt-4 mb-1.5">
                {WD.map((d, i) => (
                  <div key={i} className="text-center text-[11px] font-semibold text-ink-3">{d}</div>
                ))}
              </div>

              {/* Month grid */}
              <div className={`grid grid-cols-7 gap-1.5 transition-opacity ${loading ? "opacity-50" : ""}`}>
                {Array.from({ length: leadingBlanks }).map((_, i) => (
                  <div key={`b${i}`} aria-hidden />
                ))}
                {data.days.map((d) => {
                  const isToday = d.day === data.today;
                  const isSel = d.day === selected;
                  let style: React.CSSProperties;
                  if (d.state === "future") {
                    style = { background: "transparent", color: "#8A8170", border: "1px solid rgba(160,160,155,0.35)" };
                  } else if (d.state === "orange") {
                    const o = d.score === 2 ? ORANGE_SOFT : STATE_STYLE.orange;
                    style = { background: o.bg, color: o.ink };
                  } else {
                    const s = STATE_STYLE[d.state];
                    style = { background: s.bg, color: s.ink };
                  }
                  if (isSel) style.boxShadow = `0 0 0 2px ${FERROUS}`;
                  else if (isToday) style.boxShadow = `inset 0 0 0 2px ${NAVY}`;
                  return (
                    <button
                      key={d.day}
                      type="button"
                      onClick={() => setSelected(d.day)}
                      aria-label={`${prettyDay(d.day)} — ${d.state === "future" ? "upcoming" : d.state === "green" ? "all logged" : d.state === "red" ? "nothing logged" : `${d.score} of 3 logged`}`}
                      className="aspect-square rounded-xl flex flex-col items-center justify-center leading-none"
                      style={style}
                    >
                      <span className="text-[13px] font-semibold tabular-nums">{dayNum(d.day)}</span>
                      {d.state !== "future" && (
                        <span className="text-[9px] mt-0.5 tabular-nums opacity-85">{d.score}/3</span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Legend */}
              <div className="flex flex-wrap gap-x-4 gap-y-1.5 mt-4 text-[11px] text-ink-2">
                <Legend bg="#566A2E" label="All three" />
                <Legend bg="#E7C77E" label="2 of 3" />
                <Legend bg="#D39A2B" label="1 of 3" />
                <Legend bg="#A6382D" label="Nothing" />
                <Legend outline label="Upcoming" />
              </div>
              <p className="text-[11px] text-ink-3 mt-2 leading-relaxed">
                A day is complete with manpower, progress, and at least one photo. Every day counts — log a missed day from the weekend on Monday.
              </p>

              {/* Day detail */}
              {selectedDay && (
                <div className="mt-4 rounded-2xl border border-sandstone-100 bg-cream p-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-serif text-[17px] text-ink">{prettyDay(selectedDay.day)}</h3>
                    {selectedDay.day === data.today && (
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-ferrous-600">Today</span>
                    )}
                  </div>

                  {selectedDay.state === "future" ? (
                    <p className="text-[13px] text-ink-3 mt-2">Not expected yet.</p>
                  ) : (
                    <>
                      <ul className="mt-3 space-y-2">
                        <PillarRow label="Manpower" ok={selectedDay.manpower} />
                        <PillarRow label="Progress" ok={selectedDay.progress} />
                        <PillarRow label="Photo" ok={selectedDay.photo} okWord="Added" missWord="None" />
                      </ul>

                      <div className="mt-3 flex flex-col gap-2">
                        {!selectedDay.manpower && (
                          <CtaLink
                            href={`/mobile/${projectId}/manpower/new?date=${selectedDay.day}`}
                            label="Log manpower for this day"
                            onGo={() => setOpen(false)}
                          />
                        )}
                        {!selectedDay.progress && (
                          <CtaLink
                            href={`/mobile/${projectId}/progress/new?date=${selectedDay.day}`}
                            label="Log progress for this day"
                            onGo={() => setOpen(false)}
                          />
                        )}
                        {selectedDay.progress && !selectedDay.photo && (
                          <p className="text-[12.5px] text-ink-3">
                            Progress was logged without a photo. Add a photo with your next progress entry on this activity.
                          </p>
                        )}
                        {selectedDay.state === "green" && (
                          <p className="text-[13px] font-medium" style={{ color: "#566A2E" }}>
                            All three logged. Nothing to add.
                          </p>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </>
  );
}

function Legend({ bg, outline, label }: { bg?: string; outline?: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        className="w-3 h-3 rounded"
        style={outline ? { border: "1px solid rgba(160,160,155,0.6)" } : { background: bg }}
      />
      {label}
    </span>
  );
}

function PillarRow({
  label, ok, okWord = "Logged", missWord = "Missing",
}: { label: string; ok: boolean; okWord?: string; missWord?: string }) {
  return (
    <li className="flex items-center justify-between">
      <span className="text-[14px] text-ink">{label}</span>
      <span
        className="inline-flex items-center gap-1.5 text-[13px] font-medium"
        style={{ color: ok ? "#566A2E" : "#A6382D" }}
      >
        {ok ? <Check className="w-4 h-4" /> : <X className="w-4 h-4" />}
        {ok ? okWord : missWord}
      </span>
    </li>
  );
}

function CtaLink({ href, label, onGo }: { href: string; label: string; onGo: () => void }) {
  return (
    <Link
      href={href}
      onClick={onGo}
      className="flex items-center gap-2 rounded-xl px-4 h-11 text-[14px] font-medium text-cream active:scale-[0.99] transition-transform"
      style={{ background: "#965532" }}
    >
      <Plus className="w-4 h-4" />
      {label}
    </Link>
  );
}
