"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Lock, MapPin } from "lucide-react";
import VoiceTextarea from "./VoiceTextarea";
import { useToast } from "./Toast";
import PhotoPicker from "./PhotoPicker";
import ActivityPicker from "./ActivityPicker";
import SaveSuccessCard from "./SaveSuccessCard";
import HowThisWorks from "./HowThisWorks";
import { HINDRANCE_REASONS } from "@/lib/hindranceReasons";
import { istDayString } from "@/lib/istDay";

// Local selection state — enriched with the metadata the picker returned so
// the form can render the picked activity + preserve totalQuantity/unit for
// the % slider.
interface PickedActivity {
  id: string;
  name: string;
  taskCode: string;
  totalQuantity: number | null;
  unit: string | null;
  contractor: { id: string; name: string } | null;
  path: { blockCode: string; villaLabel: string; sectionName: string };
}

const LABOUR_CATEGORIES = ["Skilled", "Unskilled", "Mason", "Helper", "Supervisor"];

// Colab-parity progress category. Confirmed by Shraddha 2026-09-30:
// "labor supply PRW and miscellaneous ones capture the similar;
// everything is same only" — the three tabs share the same fields, so
// this is a tag on the entry rather than a shape switch. Kept in sync
// with Colab's Madhavan-side screens: New Progress shows three tabs,
// Edit Progress shows only Labour Supply / PRW (Misc. hidden on edit).
type ProgressCategory = "LABOUR_SUPPLY" | "PRW" | "MISC";
const PROGRESS_CATEGORY_LABELS: Record<ProgressCategory, string> = {
  LABOUR_SUPPLY: "Labour Supply",
  PRW: "PRW",
  MISC: "Misc.",
};

export default function NewProgressForm({
  projectId,
  initialActivityId,
  resumeDraftId,
  initialDate,
}: {
  projectId: string;
  initialActivityId?: string;
  /** When set, load this draft on mount and pre-fill the form. In
   *  resume mode, Save progress becomes "Publish", Save Draft
   *  becomes "Update draft" (still writes DRAFT status), and a
   *  Discard action lets the engineer delete without publishing. */
  resumeDraftId?: string;
  /** Pre-seed the work date (YYYY-MM-DD) — used by the coverage-calendar
   *  deep link so "log progress for the day you missed" opens on that date.
   *  Validated upstream (page), ignored when resuming a draft (the draft's
   *  own date wins via the loader effect). */
  initialDate?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const today = istDayString();
  // Backdate window removed 2026-10-07 (Vandana). Engineers can pick
  // any past date; the server still blocks future dates.

  const [selected, setSelected] = useState<PickedActivity | null>(null);
  const activityId = selected?.id ?? "";
  // Colab-parity tab selection (Madhavan zip · New Progress top of form).
  // Default matches Colab's own default (PRW). On resume of a DRAFT the
  // API returns the stored value below (see loader effect).
  const [progressCategory, setProgressCategory] = useState<ProgressCategory>("PRW");
  // Contractor is derived from the picked activity — the schedule already
  // knows which contractor owns which block/villa via WBS.contractorId, so
  // asking the engineer to re-pick it was redundant.
  const contractorId = selected?.contractor?.id ?? "";
  const [date, setDate] = useState(initialDate ?? today);
  const [achieved, setAchieved] = useState(0);
  // Progress is a single 0-100 value regardless of whether the activity
  // has a scheduled totalQuantity — every activity gets the same slider,
  // same feedback, same muscle memory. When totalQty > 0 we derive the
  // cumulative-quantity number the API stores from pctState * totalQty;
  // when totalQty == 0 we save pctState directly as a 0-100 completion.
  const [pctState, setPctState] = useState(0);
  const [reasonCode, setReasonCode] = useState<string>("");
  const [reasonNote, setReasonNote] = useState<string>("");
  const [labour, setLabour] = useState<{ category: string; count: number }[]>([
    { category: "Skilled", count: 0 },
  ]);
  const [photos, setPhotos] = useState<File[]>([]);
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Precheck gate — some activities can't be logged until a prerequisite
  // inspection on the same villa has passed. The API call fires as soon
  // as the engineer picks an activity so the block is visible before they
  // fill anything else. `null` = not fetched yet (or unknown); a blocked
  // gate keeps Save disabled and renders a banner.
  const [gate, setGate] = useState<
    | null
    | { ok: true }
    // When blocked, we also carry the prerequisite's wbsNodeId + name so
    // the callout can offer a one-tap "Raise the WIR" shortcut that
    // deep-links into /inspection/new with the required activity
    // pre-selected. `requiredWbsNodeId` is null when the gate can't
    // pinpoint a specific node — the callout omits the shortcut in
    // that case rather than sending the engineer somewhere ambiguous.
    | { ok: false; reason: string; requiredWbsNodeId: string | null; requiredActivityName: string }
  >(null);
  const [gateLoading, setGateLoading] = useState(false);
  // Colab-parity monotonic floor. When the engineer picks an activity,
  // fetch its max prior PUBLISHED cumulative and pin the slider min
  // there — progress can only increase (Madhavan zip · Edit Progress
  // shows slider min-locked to current value). Server-enforced too;
  // this just prevents the invalid-slide-then-submit dance.
  const [priorMaxCumulative, setPriorMaxCumulative] = useState(0);
  // Soft gate · when the engineer hits Save on a publish AND the slider
  // hasn't moved since the last published entry AND no delay reason is
  // picked, we show a one-tap sheet asking why — makes the reason field
  // start collecting again (it had gone silent since handover; see the
  // adoption / delay-reason diagnostic, 2026-11-02). The sheet lets them
  // either pick a reason inline or skip it; it never hard-blocks the save.
  const [showDelayPrompt, setShowDelayPrompt] = useState(false);
  // Formerly collapsed the notes/photos/labour section behind a toggle —
  // Shraddha flagged that as reading "optional" when it isn't. All fields
  // now expand inline; Save moves to the very bottom.
  // After save: show an in-place "Saved · Add another / Back to home" card
  // instead of redirecting to /mobile/{id}. Site engineers log many entries
  // per shift — booting them home every time forced 2 extra taps per entry.
  const [saved, setSaved] = useState<null | { queued: boolean; mode: "publish" | "draft"; displayId?: string }>(null);
  // When the engineer chooses "Log another on {villa}" after a save, we
  // clear the picked activity BUT keep a hint so the picker can jump the
  // user straight to that villa's milestone list on the next log. Null
  // means no hint — the picker starts at root. Only set right before we
  // hand back to the form; cleared on a full reset or a hard "Add another".
  const [sameVillaHint, setSameVillaHint] = useState<string | null>(null);

  const totalQty = selected?.totalQuantity ?? 0;
  // pctState is authoritative — the slider always shows a 0-100 value.
  // `cumulative` is derived for API storage: proportional when totalQty > 0,
  // else the pctState itself so backend still gets a numeric value.
  const pct = pctState;
  const cumulative = totalQty > 0 ? (totalQty * pctState) / 100 : pctState;

  // Draft resume · fetch the draft on mount if the parent handed us a
  // resumeDraftId. Pre-fills every field the form supports so the
  // engineer picks up exactly where they left off. Photos come back as
  // URLs (stored server-side); the picker below carries them as
  // existingPhotoUrls so the form doesn't try to re-upload them.
  const [existingPhotoUrls, setExistingPhotoUrls] = useState<string[]>([]);
  const isResume = Boolean(resumeDraftId);
  const [draftLoadFailed, setDraftLoadFailed] = useState(false);
  useEffect(() => {
    if (!resumeDraftId) return;
    let cancelled = false;
    (async () => {
      try {
        // Query the draft directly via the id-scoped route with an
        // explicit status filter opt-in — the GET list route only
        // returns drafts when status=draft, so we hit the single-row
        // endpoint that filters by id + createdById. There isn't a
        // /api/progress/[id] GET yet, so we fetch the list and pick
        // the matching row.
        const res = await fetch(
          `/api/progress?projectId=${encodeURIComponent(projectId)}&status=draft&limit=100`,
          { cache: "no-store" },
        );
        if (!res.ok) throw new Error(`Failed (${res.status})`);
        const j = await res.json();
        interface DraftFromApi {
          id: string;
          date: string;
          type?: string;
          cumulativeQuantity: number;
          achievedQuantity: number;
          notes: string | null;
          reasonCode: string | null;
          reasonNote: string | null;
          contractor: { id: string; name: string } | null;
          photos: Array<{ id: string; url: string }>;
          labour: Array<{ id: string; category: string; count: number }>;
          wbsNode: {
            id: string;
            name: string;
            taskCode: string;
            totalQuantity: number | null;
            unit: string | null;
          };
        }
        const drafts = j.entries as DraftFromApi[];
        const draft = drafts.find((d) => d.id === resumeDraftId);
        if (cancelled) return;
        if (!draft) {
          setDraftLoadFailed(true);
          return;
        }
        // Pre-fill state. Path (block/villa/section) isn't stored on
        // the entry so we synthesize a minimal PickedActivity — the
        // form only uses path for the save-card detail line and the
        // "Log another on villa" shortcut, both of which read cleanly
        // when the values are blank.
        setSelected({
          id: draft.wbsNode.id,
          name: draft.wbsNode.name,
          taskCode: draft.wbsNode.taskCode,
          totalQuantity: draft.wbsNode.totalQuantity,
          unit: draft.wbsNode.unit,
          contractor: draft.contractor,
          path: { blockCode: "", villaLabel: "", sectionName: "" },
        });
        setDate(draft.date.slice(0, 10));
        // Restore the draft's stored category tab; falls back to PRW to
        // match Colab's default when a legacy DRAFT was saved before the
        // 3-tab picker existed.
        if (draft.type === "LABOUR_SUPPLY" || draft.type === "PRW" || draft.type === "MISC") {
          setProgressCategory(draft.type);
        }
        setAchieved(draft.achievedQuantity);
        // Slider value: derive from cumulative + total, else assume the
        // stored cumulative IS the slider value (activities without a
        // scheduled quantity).
        const total = draft.wbsNode.totalQuantity ?? 0;
        setPctState(
          total > 0
            ? Math.max(0, Math.min(100, Math.round((draft.cumulativeQuantity / total) * 100)))
            : Math.max(0, Math.min(100, Math.round(draft.cumulativeQuantity))),
        );
        setNotes(draft.notes ?? "");
        setReasonCode(draft.reasonCode ?? "");
        setReasonNote(draft.reasonNote ?? "");
        setLabour(
          draft.labour.length > 0
            ? draft.labour.map((l) => ({ category: l.category, count: l.count }))
            : [{ category: "Skilled", count: 0 }],
        );
        setExistingPhotoUrls(draft.photos.map((p) => p.url));
      } catch (e) {
        if (!cancelled) {
          setDraftLoadFailed(true);
          setError(e instanceof Error ? e.message : "Couldn't load the draft.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [resumeDraftId, projectId]);

  // Fetch the precheck gate as soon as an activity is picked (or the
  // engineer swaps to a different activity). Server enforces the same
  // rule on POST — this is the pre-submit UX so nobody scrolls to Save
  // only to be refused.
  useEffect(() => {
    if (!activityId) {
      setGate(null);
      return;
    }
    let cancelled = false;
    setGateLoading(true);
    setGate(null);
    fetch(`/api/progress/precheck?wbsNodeId=${encodeURIComponent(activityId)}`, { cache: "no-store" })
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          // Network hiccup — fall open (the server will still enforce
          // on POST). Better to let the engineer keep typing than to
          // block the whole form on a transient failure.
          setGate({ ok: true });
          return;
        }
        const data = await res.json();
        // Re-check cancelled after the await — if the engineer switched
        // activities during the response body parse, the second effect's
        // setGate would land into stale state and we'd flash the wrong
        // gate for one paint.
        if (cancelled) return;
        if (data.ok) {
          setGate({ ok: true });
        } else {
          setGate({
            ok: false,
            reason: data.reason ?? "Prerequisite not met",
            requiredWbsNodeId: typeof data.requiredWbsNodeId === "string" ? data.requiredWbsNodeId : null,
            requiredActivityName: typeof data.requiredActivityName === "string" ? data.requiredActivityName : "the prerequisite",
          });
        }
      })
      .catch(() => {
        if (!cancelled) setGate({ ok: true });
      })
      .finally(() => {
        if (!cancelled) setGateLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activityId]);

  // Colab-parity monotonic floor · fetch the max prior PUBLISHED
  // cumulative on the picked activity. Runs alongside the gate check so
  // both settle before the slider renders. The slider `min` binds to
  // this value; if the current pctState is below it, we bump the state
  // up so the visible thumb starts at the floor rather than at 0%.
  useEffect(() => {
    if (!activityId || !selected) {
      setPriorMaxCumulative(0);
      return;
    }
    let cancelled = false;
    fetch(
      `/api/progress?projectId=${encodeURIComponent(projectId)}&wbsNodeId=${encodeURIComponent(activityId)}&limit=200`,
      { cache: "no-store" },
    )
      .then((r) => (r.ok ? r.json() : { entries: [] }))
      .then((j: { entries?: Array<{ status: string; cumulativeQuantity: number }> }) => {
        if (cancelled) return;
        const entries = Array.isArray(j.entries) ? j.entries : [];
        let max = 0;
        for (const e of entries) {
          if (e.status === "PUBLISHED" && typeof e.cumulativeQuantity === "number") {
            if (e.cumulativeQuantity > max) max = e.cumulativeQuantity;
          }
        }
        setPriorMaxCumulative(max);
        // Bump the slider position if the initial state is below the floor.
        const total = selected.totalQuantity ?? 0;
        const floorPct = total > 0 ? (max / total) * 100 : max;
        setPctState((cur) => (cur < Math.floor(floorPct) ? Math.floor(floorPct) : cur));
      })
      .catch(() => {
        if (!cancelled) setPriorMaxCumulative(0);
      });
    return () => {
      cancelled = true;
    };
  }, [activityId, projectId, selected]);

  function updateLabour(i: number, patch: Partial<{ category: string; count: number }>) {
    setLabour((rows) => rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  function addLabourRow() {
    setLabour((rows) => [...rows, { category: "Helper", count: 0 }]);
  }
  function removeLabourRow(i: number) {
    setLabour((rows) => rows.filter((_, idx) => idx !== i));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await submitEntry("publish");
  }

  async function handleDiscardDraft() {
    if (!resumeDraftId) return;
    if (!window.confirm("Discard this draft? You can't get it back.")) return;
    setPending(true);
    setError(null);
    try {
      const res = await fetch(`/api/progress/${resumeDraftId}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`Discard failed (${res.status})`);
      toast.info("Draft discarded.");
      router.push(`/mobile/${projectId}/site-progress`);
    } catch (e) {
      setPending(false);
      setError(e instanceof Error ? e.message : "Couldn't discard the draft.");
    }
  }

  async function handleSaveDraft() {
    // Save Draft skips both the precheck gate and the 0% check — the
    // whole point of a draft is that the engineer isn't ready to
    // commit yet. The server also skips precheck when mode="draft".
    // Still needs an activity (nothing to attach the draft to
    // otherwise); everything else is optional.
    if (!activityId) {
      setError("Pick an activity first, even for a draft.");
      return;
    }
    await submitEntry("draft");
  }

  async function submitEntry(mode: "publish" | "draft", bypassDelayPrompt = false) {
    if (mode === "publish") {
      if (!activityId) {
        setError("Pick an activity first");
        return;
      }
      // Precheck gate — the useEffect above already fetched this the moment
      // the activity was picked. Refuse the submit locally so the engineer
      // doesn't lose their typed notes to a 409 from the server.
      if (gate && !gate.ok) {
        setError(gate.reason);
        return;
      }
      // Progress % is mandatory on publish — a save with 0% would be
      // indistinguishable from an accidental submit and pollutes
      // downstream reports.
      if (!(pctState > 0)) {
        setError("Drag the % slider — how much is done?");
        return;
      }
      // Delay-reason soft gate · when the slider hasn't moved since the
      // last published entry and the engineer hasn't picked a reason,
      // ask once. Skipped when the activity is already at 100% (nothing
      // left to delay). Can be bypassed from the modal's "Save without
      // a reason" button, which re-enters this function with the flag.
      const isAtCeiling = pctState >= 100;
      const noDelta = cumulative <= priorMaxCumulative;
      const noReasonPicked = !reasonCode && reasonNote.trim().length === 0;
      if (!bypassDelayPrompt && !isAtCeiling && noDelta && noReasonPicked) {
        setShowDelayPrompt(true);
        return;
      }
    }
    // Guard against a second Save tap while the first request is in
    // flight. `pending` also disables the Save buttons, but a fast
    // double-tap can still land before the state update propagates.
    if (pending) return;
    setPending(true);
    setError(null);
    const isDraft = mode === "draft";

    // Try to upload photos inline first (fast path). If the online upload
    // fails, we queue the whole entry WITH the raw photo blobs — the offline
    // queue's upload step will retry the photos on flush and then fire the
    // main entry POST. Nothing gets saved to prod without its photos.
    // Resumed drafts start from `existingPhotoUrls` (server-stored URLs
    // from the draft) so photos aren't re-uploaded on publish.
    let photoUrls: string[] = [...existingPhotoUrls];
    let photosNeedQueue: { filename: string; scope: string; blob: Blob }[] = [];
    if (photos.length > 0) {
      const scope = `progress-${projectId}`;
      const fd = new FormData();
      fd.set("scope", scope);
      for (const p of photos) fd.append("file", p);
      try {
        const upRes = await fetch("/api/upload", { method: "POST", body: fd });
        if (upRes.ok) {
          const upData = await upRes.json();
          photoUrls = [...photoUrls, ...upData.urls];
        } else {
          photosNeedQueue = photos.map((f) => ({ filename: f.name, scope, blob: f }));
        }
      } catch {
        photosNeedQueue = photos.map((f) => ({ filename: f.name, scope, blob: f }));
      }
    }

    const payload = {
      // One stable key per submission, reused for the direct POST and any
      // offline-queue replay, so a lost response doesn't create a duplicate.
      idempotencyKey: crypto.randomUUID(),
      wbsNodeId: activityId,
      date,
      type: progressCategory,
      achievedQuantity: achieved,
      cumulativeQuantity: cumulative,
      contractorId: contractorId || null,
      notes,
      labour,
      photoUrls,
      reasonCode: reasonCode || undefined,
      reasonNote: reasonNote.trim() || undefined,
      mode,
    };
    const entryLabel = isDraft
      ? `Progress draft for ${selected?.name ?? "activity"}`
      : `Progress for ${selected?.name ?? "activity"}`;

    // Resume-mode routing splits into two:
    //   · Publish → POST /api/progress/{id}/publish — server upgrades
    //     DRAFT → PUBLISHED and runs the rollup + milestone + audit
    //     that were skipped on the original save.
    //   · Re-save as draft → PATCH /api/progress/{id} — updates the
    //     existing draft row in place. Without this it would POST a
    //     duplicate row, leaving two half-finished drafts for the same
    //     activity.
    // Fresh entries (isResume=false) always POST /api/progress with
    // mode "publish" or "draft".
    const isPublishingResumedDraft = isResume && mode === "publish";
    const isResavingResumedDraft = isResume && mode === "draft";
    let endpoint = "/api/progress";
    let method: "POST" | "PATCH" = "POST";
    if (isPublishingResumedDraft) {
      endpoint = `/api/progress/${resumeDraftId}/publish`;
    } else if (isResavingResumedDraft) {
      endpoint = `/api/progress/${resumeDraftId}`;
      method = "PATCH";
    }
    // /publish and PATCH take the payload minus mode + idempotency +
    // wbsNodeId (activity can't change on an existing row).
    const remotePayload = isPublishingResumedDraft || isResavingResumedDraft
      ? { ...payload, mode: undefined, idempotencyKey: undefined, wbsNodeId: undefined }
      : payload;

    // Photos couldn't upload → queue the WHOLE entry with raw blobs. Skip
    // this branch for resume-mode calls: /publish and PATCH act on an
    // existing server row, so a failed new-photo upload isn't a
    // data-loss risk — the engineer just retries when back online.
    if (photosNeedQueue.length > 0 && !isPublishingResumedDraft && !isResavingResumedDraft) {
      const { enqueue } = await import("@/lib/offlineQueue");
      await enqueue({
        endpoint: "/api/progress",
        method: "POST",
        body: payload,
        label: entryLabel,
        photos: photosNeedQueue,
        photosField: "photoUrls",
      });
      setPending(false);
      toast.info("Saved on this device. Photos will upload when you're back online.");
      setSaved({ queued: true, mode });
      router.refresh();
      return;
    }

    // Try the network first. If it succeeds, great — entry is saved and we
    // navigate away. If it fails (offline, slow signal, server hiccup), we
    // drop fresh entries into the offline queue; resume-mode calls
    // surface the error inline (the server row still exists, so nothing
    // is lost — the engineer just retries).
    let saved = false;
    let serverDisplayId: string | undefined;
    try {
      const res = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(remotePayload),
      });
      if (res.ok) {
        saved = true;
        // Colab-parity PROG-XXXXXXXX id — show it on the success card
        // so the engineer has a receipt. Ignore parse errors: an old
        // server that doesn't return the id shouldn't block the flow.
        try {
          const j = await res.json();
          if (j?.entry?.displayId) serverDisplayId = j.entry.displayId;
          else if (j?.displayId) serverDisplayId = j.displayId;
        } catch {}
      } else if (res.status >= 400 && res.status < 500) {
        const data = await res.json().catch(() => null);
        setPending(false);
        setError(data?.error ?? `Save failed (${res.status})`);
        return;
      } else if (isPublishingResumedDraft || isResavingResumedDraft) {
        setPending(false);
        setError("Couldn't save right now. Try again in a moment.");
        return;
      } else {
        // 5xx on a fresh entry — queue it and let the user keep moving.
        const { enqueue } = await import("@/lib/offlineQueue");
        await enqueue({ endpoint: "/api/progress", method: "POST", body: payload, label: entryLabel });
      }
    } catch {
      if (isPublishingResumedDraft || isResavingResumedDraft) {
        setPending(false);
        setError("You're offline — reconnect and try saving the draft again.");
        return;
      }
      // Network error on a fresh entry → queue.
      const { enqueue } = await import("@/lib/offlineQueue");
      await enqueue({ endpoint: "/api/progress", method: "POST", body: payload, label: entryLabel });
    }
    setPending(false);

    // Always confirm the save — pre-toast, an online save with no warnings
    // showed NO feedback at all, and engineers on slow networks would
    // double-submit thinking nothing happened.
    if (saved) {
      toast.success(isDraft ? "Draft saved." : "Progress saved.");
    } else {
      toast.info("Saved on this device. It will sync when you're back online.");
    }
    // Advance the monotonic floor to reflect the just-submitted value so
    // a subsequent "Add another" on the same activity starts from the
    // correct minimum. Skip on queued (offline) saves — the server
    // hasn't confirmed the write, so priorMax shouldn't budge yet.
    if (saved && mode === "publish" && cumulative > priorMaxCumulative) {
      setPriorMaxCumulative(cumulative);
    }
    setSaved({ queued: !saved, mode, displayId: serverDisplayId });
    router.refresh();
  }

  /**
   * Reset everything AND drop the picked activity — but stash the villa
   * label so the ActivityPicker jumps straight to that villa's milestone
   * list. Used by the "Log another on {villa}" CTA on the save card:
   * engineers moving between activities on the same villa (say, from
   * plinth to shuttering) no longer walk the contractor + villa steps
   * every time.
   */
  function resetForNextOnSameVilla() {
    const villaLabel = selected?.path.villaLabel ?? null;
    setDate(today);
    setAchieved(0);
    setPctState(0);
    setReasonCode("");
    setReasonNote("");
    setLabour([{ category: "Skilled", count: 0 }]);
    setPhotos([]);
    setNotes("");
    setError(null);
    setSaved(null);
    setSelected(null);
    setSameVillaHint(villaLabel);
  }

  /**
   * Full reset: activity AND villa cleared, so the ActivityPicker
   * starts back at the location-first screen (block → villa → …).
   * Shraddha 2026-09-30: the primary post-save action for a site
   * engineer walking Amanvana is "hop to the next villa" — never
   * "same villa again". Distinct from resetForNextOnSameVilla which
   * pre-seeds the villa; here we intentionally clear the villa hint
   * so the picker DOESN'T short-cut.
   */
  function resetForNextOnDifferentVilla() {
    setDate(today);
    setAchieved(0);
    setPctState(0);
    setReasonCode("");
    setReasonNote("");
    setLabour([{ category: "Skilled", count: 0 }]);
    setPhotos([]);
    setNotes("");
    setError(null);
    setSaved(null);
    setSelected(null);
    setSameVillaHint(null);
  }

  if (saved) {
    const isDraft = saved.mode === "draft";
    return (
      <SaveSuccessCard
        title={isDraft ? "Draft saved" : "Progress saved"}
        // Tell the engineer what the two "Add another" paths do: the
        // context CTA keeps them on the just-saved villa (skips the block
        // → villa drill on the next log); "Add another" keeps THIS
        // activity so they can update just what changed. For drafts the
        // detail line says where to find it later.
        detail={
          isDraft
            ? selected
              ? `Stashed as a draft for ${selected.name} on ${selected.path.villaLabel}${saved.displayId ? ` · ${saved.displayId}` : ""}. Find it under Drafts on the Progress list to finish and publish.`
              : "Stashed as a draft. Find it under Drafts on the Progress list to finish and publish."
            : selected
              ? `Logged for ${selected.name} · Block ${selected.path.blockCode} · ${selected.path.villaLabel}${saved.displayId ? ` · ${saved.displayId}` : ""}.`
              : saved.displayId
                ? `Logged as ${saved.displayId}.`
                : undefined
        }
        projectId={projectId}
        // Primary CTA: log on another villa — starts the ActivityPicker
        // at the location-first screen (Shraddha 2026-09-30 rule: after
        // saving, the engineer should NOT default back to the same
        // villa; they're usually walking to the next one).
        onAddAnother={resetForNextOnDifferentVilla}
        addAnotherSublabel="Log progress on another villa"
        // Secondary CTA (dark button above the "Add another" one):
        // stays on the same villa, picks a new activity. For engineers
        // finishing multiple activities on the same villa in one visit.
        contextAction={
          selected
            ? {
                label: `Log another on ${selected.path.villaLabel}`,
                sublabel: "Same villa, pick a new activity",
                onSelect: resetForNextOnSameVilla,
              }
            : undefined
        }
        queued={saved.queued}
      />
    );
  }

  return (
    <form onSubmit={handleSubmit} className="px-5 py-5 space-y-6">
      {/* Sticky villa + activity banner (Vandana 2026-10-21). Progress
          team reported losing track of which villa they were logging to
          mid-entry: by the time they're deep in % / notes / labour /
          photos, the Step 1 "Activity" card has scrolled off-screen,
          and they'd been typing a progress note against what they
          thought was Villa 15 when they were actually on Villa 7. This
          strip pins to the top of the scroll container as soon as an
          activity is picked and stays there for the rest of the form.
          Edge-to-edge via -mx-5 so it reads as a bar, not another
          card. Hidden until `selected` is set; when editing a resumed
          draft the selection fills in on the first render so this is
          visible from the start. */}
      {selected && (
        <div
          className="sticky top-0 z-20 -mx-5 -mt-5 mb-1 border-b border-sandstone-200 bg-ivory/95 backdrop-blur-sm px-5 py-2"
          aria-label="Current villa and activity"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="shrink-0 inline-flex items-center gap-1 rounded-md bg-ferrous-500 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-white">
              <MapPin className="w-3 h-3" />
              {selected.path.villaLabel || `Block ${selected.path.blockCode}`}
            </span>
            <span className="truncate text-[13px] font-medium text-ink">
              {selected.name}
            </span>
          </div>
          <p className="mt-0.5 truncate text-[11px] text-ink-3">
            Block {selected.path.blockCode} · {selected.path.sectionName}
          </p>
        </div>
      )}

      {/* Editorial heading — matches the Amanvana-native language from the
          home. Kept the H1 here so the page title stays with the form and
          readers land on the right heading level. */}
      <header>
        {isResume && (
          <p className="font-serif italic text-[13px] text-ferrous-600 tracking-wide mb-1">
            Resuming your draft
          </p>
        )}
        <h1 className="font-serif text-[28px] leading-tight text-ink">
          {isResume ? "Finish your progress" : "Log progress"}
        </h1>
        {draftLoadFailed && (
          <p className="text-[13px] text-ferrous-600 mt-2">
            Couldn&apos;t load that draft. It may have been discarded or published from another device.
          </p>
        )}
      </header>

      {/* Onboarding · plain-English walkthrough for the site team.
          Auto-expanded on first visit, collapsed once dismissed.
          Hidden in resume mode since the engineer already knows the flow. */}
      {!isResume && (
        <HowThisWorks
        title="How to log progress"
        storageKey="siddhi.htw.progress"
        steps={[
          "Pick the villa and the activity you worked on today (for example: Villa 15, Footing Concreting).",
          "Drag the % slider to show how much of that activity is done in total — not just today's work.",
          "Add 2 or 3 photos: one of the activity, one of the workers, one of anything unusual.",
          "Type or say what got done today — tap the mic if you'd rather talk.",
          "Add a labour row for each trade that worked, with how many people.",
          "If work was delayed, pick a delay reason so the team knows.",
          "Tap Save progress at the bottom.",
        ]}
        />
      )}

      {/* Labour Supply / PRW / Misc. tabs used to sit here. Shraddha
          2026-09-30 removed them from the New Progress flow: the site
          team files everything under one shape, and the split was
          decorative in Siddhi (all three tabs already collected the
          same fields). Category state defaults to PRW under the hood
          so the API payload is unchanged and drafts / edits still
          round-trip. If the split ever comes back the tab block is
          the thing to restore. */}

      {/* Step 1 · Activity */}
      <section>
        <Step number={1} label={selected ? "Activity" : "Pick an activity"} />
        <div className="mt-3">
          {selected ? (
            /* Once the activity is picked, the card just reads it back.
               No inline "Change" affordance — Shraddha, Sep 22: the
               back arrow in the header is enough to abandon and pick
               again if the wrong activity landed. Keeps the form
               calmer during the log flow. */
            <div className="rounded-2xl border border-sandstone-100 bg-cream px-4 py-3">
              <div className="text-[15px] font-semibold text-ink leading-tight">{selected.name}</div>
              <div className="text-[12px] text-ink-3 mt-0.5 truncate">
                Block {selected.path.blockCode} · {selected.path.villaLabel} · {selected.path.sectionName}
              </div>
            </div>
          ) : (
            <ActivityPicker
              projectId={projectId}
              initialActivityId={initialActivityId}
              initialVillaLabel={sameVillaHint ?? undefined}
              onPick={(a) => {
                setSelected(a);
                setPctState(0);
                // The hint has served its purpose the moment the engineer
                // picks an activity — clear it so a subsequent hard "Add
                // another" (or a manual back-out) doesn't re-preseed.
                setSameVillaHint(null);
              }}
            />
          )}
        </div>
      </section>

      {selected && gate && !gate.ok && (
        <section
          role="alert"
          className="rounded-2xl border border-ferrous-200 bg-ferrous-50/60 px-4 py-4"
        >
          <div className="flex items-start gap-3">
            <span className="w-9 h-9 rounded-full bg-ferrous-500 text-white flex items-center justify-center shrink-0">
              <Lock className="w-4 h-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold text-ferrous-700 uppercase tracking-[0.14em]">
                Precheck required
              </p>
              <p className="text-[14px] text-ink mt-1 leading-snug">
                {gate.reason}
              </p>
              <p className="text-[12px] text-ink-3 mt-2 leading-snug">
                Raise a Work Inspection Request for the prerequisite, get it
                passed, then come back here to log progress.
              </p>
              {/* One-tap shortcut into /inspection/new with the required
                  activity pre-selected. Only shown when the gate knows
                  exactly which wbsNode to raise the WIR against —
                  otherwise the button would either send the engineer
                  somewhere ambiguous or force them to search from a
                  cold start. */}
              {gate.requiredWbsNodeId && (
                <Link
                  href={`/mobile/${projectId}/inspection/new?wbsNodeId=${encodeURIComponent(gate.requiredWbsNodeId)}`}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-ferrous-500 text-white text-[13px] font-semibold px-4 py-2 shadow-card active:scale-[0.99]"
                >
                  Raise the WIR for {gate.requiredActivityName}
                </Link>
              )}
            </div>
          </div>
        </section>
      )}

      {selected && (
        <>
          {/* Progress · one uniform 0-100 slider for every activity. The
              activity may or may not have a scheduled totalQuantity — the
              engineer shouldn't care, and shouldn't see two different
              layouts. The optional "N / M units" line under the % only
              renders when totalQty > 0, purely for context; it doesn't
              change how the engineer interacts. */}
          <section>
            <Step number={2} label="How much done in total?" />
            <div className="mt-3 rounded-2xl border border-sandstone-100 bg-cream p-4">
              <div className="flex items-baseline gap-2">
                {/* Shraddha 2026-10-01: engineers wanted to type the
                    percentage directly in addition to dragging the
                    slider — faster for exact numbers like 35 or 50
                    where dragging on a phone is imprecise. The input
                    shares pctState with the range below so the two
                    stay in sync. Clamped to [floorPct, 100] on each
                    keystroke so a stray "500" can't slip through. */}
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(pct)}
                  onChange={(e) => {
                    const raw = Number(e.target.value);
                    if (!Number.isFinite(raw)) return;
                    setPctState(Math.max(0, Math.min(100, raw)));
                  }}
                  aria-label="Progress percentage"
                  className="font-serif text-ferrous-600 bg-transparent border-b border-dashed border-sandstone-200 focus:border-ferrous-500 focus:outline-none w-[1.6em] text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:hidden [&::-webkit-outer-spin-button]:hidden"
                  style={{ fontSize: "48px", lineHeight: "1", letterSpacing: "-0.02em", fontVariantNumeric: "tabular-nums" }}
                />
                <span className="font-serif text-[22px] text-ferrous-600 leading-none">%</span>
                {totalQty > 0 && (
                  <span className="ml-auto text-[12px] text-ink-3 tabular-nums">
                    {cumulative.toFixed(1)} / {totalQty} {selected.unit ?? "units"}
                  </span>
                )}
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={pct}
                onChange={(e) => setPctState(Number(e.target.value))}
                className="siddhi-range mt-3"
                aria-label="Progress"
              />
              <div className="flex justify-between text-[11px] uppercase tracking-[0.14em] text-ink-3 mt-2">
                <span>Not started</span>
                <span>Complete</span>
              </div>
              {/* Reduction hint · Vandana 2026-10-07: monotonic lock
                  removed. Engineers can now drag below the last-logged
                  value to fix an over-count, but if they do, the server
                  requires a one-line note (notes OR reasonNote ≥ 3
                  chars). Hint flips tone based on whether the current
                  pct is below the prior max. */}
              {priorMaxCumulative > 0 && (() => {
                const priorText = totalQty > 0
                  ? `${priorMaxCumulative.toFixed(1)} / ${totalQty} ${selected.unit ?? "units"} (${Math.floor((priorMaxCumulative / totalQty) * 100)}%)`
                  : `${priorMaxCumulative.toFixed(0)}%`;
                const isReducing = cumulative < priorMaxCumulative;
                const hasExplanation = notes.trim().length >= 3 || reasonNote.trim().length >= 3;
                if (isReducing) {
                  return (
                    <p className={`text-[11px] mt-2 leading-snug ${hasExplanation ? "text-ink-3" : "text-ferrous-600"}`}>
                      You&apos;re reducing progress below the last logged value ({priorText}).
                      {hasExplanation
                        ? " Thanks — your note explains why."
                        : " Please add a short note below (e.g. “Fixing earlier over-count”) before saving."}
                    </p>
                  );
                }
                return (
                  <p className="text-[11px] text-ink-3 mt-2 leading-snug">
                    Last logged {priorText}. You can edit this freely — if you lower it, add a short note below.
                  </p>
                );
              })()}
            </div>
          </section>

          {/* Details section — always visible. Photos, notes, labour and
              delay reason are part of a full progress entry, not "nice to
              have" behind a toggle: hiding them behind "Add photos, notes,
              labour, delay reason" made the whole block read as optional
              which it isn't. Save moves to the very bottom so the site
              engineer scrolls through everything before pressing it. */}
          <section>
            <div className="space-y-5">
                {/* Voice notes first — a big pill inside VoiceTextarea
                    makes voice the obvious way in. Copy: "Tell us what
                    you did" instead of the older "Optional comments". */}
                <label className="block">
                  <span className="text-[13px] font-semibold text-ink">Notes</span>
                  <p className="text-[12px] text-ink-3 mb-2">
                    Tap the mic and just talk — we&apos;ll write it down.
                  </p>
                  <VoiceTextarea
                    rows={2}
                    value={notes}
                    onChange={setNotes}
                    placeholder="Tell us what you did today…"
                  />
                </label>

                {/* Photos */}
                <div>
                  <PhotoPicker photos={photos} setPhotos={setPhotos} max={4} label="Photos" />
                  {photos.length === 0 && (
                    <p className="mt-2 text-[12px] text-ink-3 leading-snug">
                      Three quick photos help — the activity, the workers, any issue.
                    </p>
                  )}
                </div>

                {/* Labour rows — same repeating pattern the manpower form
                    already uses. Always visible now that the Type tabs
                    are gone; every progress entry treats labour as the
                    primary thing being tracked. */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-semibold text-ink">Labour</span>
                    <button
                      type="button"
                      onClick={addLabourRow}
                      className="text-[13px] text-ferrous-600 font-medium"
                    >
                      + Add row
                    </button>
                  </div>
                  {labour.map((row, i) => (
                    <div key={i} className="flex gap-2">
                      <select
                        value={row.category}
                        onChange={(e) => updateLabour(i, { category: e.target.value })}
                        className="flex-1 rounded-lg border border-stone-300 bg-white px-3 py-2 text-[15px]"
                      >
                        {LABOUR_CATEGORIES.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min={0}
                        inputMode="numeric"
                        value={row.count}
                        onChange={(e) => updateLabour(i, { count: Math.max(0, Math.floor(Number(e.target.value))) })}
                        className="w-24 rounded-lg border border-stone-300 bg-white px-3 py-2 text-[15px] tabular-nums"
                      />
                      {labour.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeLabourRow(i)}
                          className="text-stone-400 hover:text-red-500 text-lg min-h-11 min-w-11 flex items-center justify-center"
                          aria-label="Remove"
                        >
                          🗑
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                {/* Delay reason — compact single line so it doesn't
                    dominate the form; the picker is still there when the
                    engineer needs it. */}
                <label className="block">
                  <span className="text-[13px] font-semibold text-ink">
                    Delay reason <span className="text-ink-3 font-normal">(optional)</span>
                  </span>
                  <select
                    value={reasonCode}
                    onChange={(e) => setReasonCode(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-[15px]"
                  >
                    <option value="">— No delay</option>
                    {HINDRANCE_REASONS.map((r) => (
                      <option key={r.code} value={r.code}>{r.label}</option>
                    ))}
                  </select>
                </label>

                {reasonCode && (
                  <label className="block">
                    <span className="text-[13px] font-semibold text-ink">
                      More detail <span className="text-ink-3 font-normal">(optional)</span>
                    </span>
                    <input
                      type="text"
                      value={reasonNote}
                      onChange={(e) => setReasonNote(e.target.value)}
                      maxLength={500}
                      placeholder="e.g. cement delivery skipped for the day"
                      className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-[15px]"
                    />
                  </label>
                )}

                {/* Date — defaults to today, but any past date is allowed
                    (2026-10-07 Vandana: removed the 7-day cap). Future
                    dates stay blocked by max={today}; the server also
                    rejects future dates as a belt-and-braces guard. */}
                <label className="block">
                  <span className="text-[13px] font-semibold text-ink">Date</span>
                  <input
                    type="date"
                    required
                    value={date}
                    max={today}
                    onChange={(e) => setDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-[15px]"
                  />
                  <p className="text-[12px] text-ink-3 mt-1">
                    Defaults to today. Pick any past date to back-log.
                  </p>
                </label>
              </div>
          </section>

          {/* Save · sits at the very end so the engineer scrolls through
              every part of the entry before committing. Disabled while
              the precheck gate is loading or blocked, so a slow network
              can't let a gated activity through by accident.
              In resume mode this becomes "Publish" — the draft gets
              promoted to PUBLISHED status. */}
          <button
            type="submit"
            disabled={pending || !activityId || pctState <= 0 || gateLoading || (gate ? !gate.ok : false)}
            className="w-full rounded-full bg-ink text-cream py-4 text-[16px] font-semibold shadow-card disabled:opacity-60 active:scale-[0.99]"
          >
            {pending ? "Saving…" : isResume ? "Publish progress" : "Save progress"}
          </button>

          {/* Save Draft · secondary escape hatch for site engineers
              interrupted mid-entry. Skips the % and precheck gates so
              even a half-typed entry stashes cleanly. Shown whenever
              an activity is picked — in resume mode it updates the
              existing draft row in place (PATCH), so the engineer can
              stash changes to a draft they already resumed without
              publishing yet. */}
          {activityId && (
            <button
              type="button"
              onClick={handleSaveDraft}
              disabled={pending}
              className="w-full rounded-full bg-white border border-stone-200 text-ink py-4 text-[15px] font-medium disabled:opacity-60 active:scale-[0.99]"
            >
              {pending ? "Saving…" : isResume ? "Save draft" : "Save as Draft"}
            </button>
          )}

          {/* Discard · resume-mode-only. Soft-deletes the draft and
              sends the engineer back to the Progress list. Guarded
              with a browser confirm so a stray tap doesn't wipe a
              draft they were still using. */}
          {isResume && (
            <button
              type="button"
              onClick={handleDiscardDraft}
              disabled={pending}
              className="w-full rounded-full bg-white border border-ferrous-200 text-ferrous-600 py-4 text-[14px] font-medium disabled:opacity-60 active:scale-[0.99]"
            >
              Discard draft
            </button>
          )}
        </>
      )}

      {error && <p className="text-sm text-ferrous-600">{error}</p>}

      {/* Delay-reason soft prompt — fires only when the slider hasn't
          moved since the last published entry AND no reason is picked.
          Never hard-blocks: the "Save without a reason" link always
          lets the engineer through. See submitEntry() for the trigger. */}
      {showDelayPrompt && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-ink/40"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delay-prompt-title"
        >
          <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl bg-white p-5 pb-6 shadow-card space-y-4">
            <div>
              <h2
                id="delay-prompt-title"
                className="text-[16px] font-semibold text-ink"
              >
                No progress since last entry
              </h2>
              <p className="text-[13px] text-ink-3 mt-1">
                Pick a delay reason so the team knows why work didn&apos;t move
                today — or save this entry as-is.
              </p>
            </div>

            <label className="block">
              <span className="text-[13px] font-semibold text-ink">Delay reason</span>
              <select
                value={reasonCode}
                onChange={(e) => setReasonCode(e.target.value)}
                className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-[15px]"
                autoFocus
              >
                <option value="">— Choose a reason</option>
                {HINDRANCE_REASONS.map((r) => (
                  <option key={r.code} value={r.code}>{r.label}</option>
                ))}
              </select>
            </label>

            {reasonCode && (
              <label className="block">
                <span className="text-[13px] font-semibold text-ink">
                  More detail <span className="text-ink-3 font-normal">(optional)</span>
                </span>
                <input
                  type="text"
                  value={reasonNote}
                  onChange={(e) => setReasonNote(e.target.value)}
                  maxLength={500}
                  placeholder="e.g. cement delivery skipped for the day"
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-[15px]"
                />
              </label>
            )}

            <div className="space-y-2 pt-1">
              <button
                type="button"
                disabled={!reasonCode}
                onClick={() => {
                  setShowDelayPrompt(false);
                  // Pass bypass so the gate doesn't re-fire — the user
                  // did pick a reason, we're honouring their choice.
                  void submitEntry("publish", true);
                }}
                className="w-full rounded-full bg-ink text-cream py-3 text-[15px] font-semibold disabled:opacity-50"
              >
                Save with reason
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowDelayPrompt(false);
                  void submitEntry("publish", true);
                }}
                className="w-full py-2 text-[13px] text-ink-3 underline"
              >
                Save without a reason
              </button>
              <button
                type="button"
                onClick={() => setShowDelayPrompt(false)}
                className="w-full py-2 text-[12px] text-ink-4"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </form>
  );
}

/**
 * Numbered step marker for the three-step flow. Small ferrous chip + label
 * — reads as "this is what to do next", not a decorative heading.
 */
function Step({ number, label }: { number: number; label: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-ferrous-500 text-white text-[12px] font-bold font-serif">
        {number}
      </span>
      <span className="text-[15px] font-semibold text-ink">{label}</span>
    </div>
  );
}
