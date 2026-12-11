"use client";

/**
 * The clip editor — what the queue's clip modal becomes for users with the
 * `clipEditor` flag. Same entry point and the same props as the classic
 * ClipTriageDialog, so the queue doesn't know which one it mounted.
 *
 * Shape of the editor (see src/lib/clip-editor/doc.ts for the model):
 *   session (server) → store (doc + undo) → plan → scene
 *                                             ├─ Stage            (preview)
 *                                             ├─ TranscriptEditor (word edits)
 *                                             ├─ Transport        (scrub + trim)
 *                                             └─ Inspector        (layer props)
 * Everything below the store is a pure function of the doc, recomputed on
 * each edit. Export sends nothing but "export what you have saved" — the
 * server renders from its own copy of the doc, never from client state.
 *
 * A second tab, Post, puts the clip's post copy next to the stage
 * (post-pane.tsx). The two tabs share one DOM — panes are hidden, not
 * unmounted — so switching never reloads the video.
 *
 * A post on X opens POST FIRST ("The Post": Post | Video): there the copy is
 * the work and the video rides along — see `postFirst` below.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  LayoutTemplateIcon,
  LinkIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  RectangleHorizontalIcon,
  RectangleVerticalIcon,
  Redo2Icon,
  SparklesIcon,
  TimerOffIcon,
  Undo2Icon,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { KillIdeaDialog } from "@/components/dashboard/kill-idea-dialog";
import { aspectOfCanvas, isSourceSection, lookFromDoc, type AspectRatio, type ClipEditDoc } from "@/lib/clip-editor/doc";
import { compileRenderPlan } from "@/lib/clip-editor/plan";
import { placeNoteOnDraft } from "@/lib/clip-editor/review-notes";
import { resolveScene } from "@/lib/clip-editor/scene";
import { buildTranscriptView } from "@/lib/clip-editor/transcript-view";
import { findSilences, mediaEditorWords, rangeForWordRun } from "@/lib/clip-editor/words";
import { runUpSkip } from "@/lib/clip-editor/trim-habits";
import { addRemoval } from "@/lib/clip-editor/removals";
import { editorEscapeStep, editorIgnoresClose, isTypingTarget } from "@/lib/clip-editor/dismiss";
import type { ClipEditorSession } from "@/lib/services/clip-editor/session";
import { Inspector } from "./inspector";
import { clearBackup, takeBackup, writeBackup } from "./local-backup";
import { PlaybackEngine } from "./playback-engine";
import { PostPane } from "./post-pane";
import { Stage } from "./stage";
import {
  EditorStoreContext,
  commands,
  createEditorStore,
  useEditor,
  useEditorStoreApi,
} from "./store";
import { framingFor, useFraming } from "./framing";
import { TranscriptEditor, type SpeakerLabels } from "./transcript-editor";
import { StitchSuggestions, useStitchMoments } from "./stitch-suggestions";
import { speakerColor, speakerLabel } from "@/components/dashboard/transcript-speakers";
import { Transport } from "./transport";
import type { TimelineNote } from "./timeline";
import { trackUsage } from "@/lib/usage/track";
import { useCanEditBrand } from "@/components/brand-access";
import type { IdeaNav } from "@/components/dashboard/idea-nav";

const AUTOSAVE_DELAY_MS = 900;

export interface ClipEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clipIdeaId: string | null;
  brand: string;
  onDone: () => void;
  /** The editor can't open this idea (no video, no transcript, decided
   *  elsewhere, or the request failed) — caller shows the classic dialog. */
  onUnsupported: () => void;
  /** Previous / Next between the queue's clip ideas (the queue table only). */
  nav?: IdeaNav;
}

export function ClipEditorDialog({
  open,
  onOpenChange,
  clipIdeaId,
  brand,
  onDone,
  onUnsupported,
  nav,
}: ClipEditorDialogProps) {
  const [session, setSession] = useState<ClipEditorSession | null>(null);

  useEffect(() => {
    if (open) trackUsage("modal:clip-editor", brand);
  }, [open, brand]);

  useEffect(() => {
    if (!open || !clipIdeaId) {
      setSession(null);
      return;
    }
    let cancelled = false;
    setSession(null);
    void (async () => {
      try {
        const res = await fetch(`/api/clip-ideas/${clipIdeaId}/editor`);
        if (cancelled) return;
        if (!res.ok) return onUnsupported();
        setSession((await res.json()) as ClipEditorSession);
      } catch {
        if (!cancelled) onUnsupported();
      }
    })();
    return () => {
      cancelled = true;
    };
    // onUnsupported is a fresh closure each render; keying on it would refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, clipIdeaId]);

  // Esc inside the editor lets go of a selection before it closes anything;
  // the workspace answers "did Esc have something to let go of?" here.
  // See src/lib/clip-editor/dismiss.ts.
  const escapeRef = useRef<(() => boolean) | null>(null);
  // "Has anything changed since this idea opened?" — answered by the
  // workspace; null while the editor is still loading (nothing to lose then).
  const untouchedRef = useRef<(() => boolean) | null>(null);

  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        const untouched = untouchedRef.current ? untouchedRef.current() : true;
        if (!next && editorIgnoresClose(details.reason, { untouched })) {
          details.cancel();
          trackUsage("clip-editor:kept-open:outside", brand);
          return;
        }
        if (!next && details.reason === "outside-press") trackUsage("clip-editor:closed-outside", brand);
        if (!next && details.reason === "escape-key" && escapeRef.current?.()) {
          details.cancel();
          return;
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="flex h-[94vh] w-[97vw] max-w-[97vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1560px,97vw)]">
        {session ? (
          <EditorRoot
            key={session.edit.id ?? session.clipIdea.id}
            session={session}
            brand={brand}
            onDone={onDone}
            onClose={() => onOpenChange(false)}
            nav={nav}
            escapeRef={escapeRef}
            untouchedRef={untouchedRef}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-muted-foreground">
            <DialogTitle className="sr-only">The Clip</DialogTitle>
            <Loader2Icon className="size-5 animate-spin" />
            <span className="text-sm">Opening the editor…</span>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditorRoot(props: {
  session: ClipEditorSession;
  brand: string;
  onDone: () => void;
  onClose: () => void;
  nav?: IdeaNav;
  escapeRef?: React.MutableRefObject<(() => boolean) | null>;
  untouchedRef?: React.MutableRefObject<(() => boolean) | null>;
}) {
  const [{ store, recovered }] = useState(() => {
    const { clipIdea, edit } = props.session;
    const recoveredDoc = takeBackup(clipIdea.id, edit.revision, edit.doc);
    return {
      store: createEditorStore({ doc: edit.doc, revision: edit.revision, recoveredDoc, imageUrls: props.session.imageUrls, mediaUrls: props.session.mediaUrls }),
      recovered: recoveredDoc !== null,
    };
  });
  useEffect(() => {
    if (recovered) {
      toast.message("Recovered unsaved changes", {
        description: "Edits that hadn't reached the server were restored from this browser.",
      });
    }
  }, [recovered]);
  return (
    <EditorStoreContext.Provider value={store}>
      <EditorWorkspace {...props} />
    </EditorStoreContext.Provider>
  );
}

const ASPECT_OPTIONS: { aspect: AspectRatio; label: string; hint: string }[] = [
  { aspect: "16:9", label: "Landscape", hint: "X, LinkedIn, YouTube" },
  { aspect: "9:16", label: "Portrait", hint: "Instagram, TikTok, Shorts" },
];

function fmtDuration(sec: number): string {
  const t = Math.max(0, Math.round(sec));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

function EditorWorkspace({
  session,
  brand,
  onDone,
  onClose,
  nav,
  escapeRef,
  untouchedRef,
}: {
  session: ClipEditorSession;
  brand: string;
  onDone: () => void;
  onClose: () => void;
  nav?: IdeaNav;
  escapeRef?: React.MutableRefObject<(() => boolean) | null>;
  untouchedRef?: React.MutableRefObject<(() => boolean) | null>;
}) {
  const router = useRouter();
  const storeApi = useEditorStoreApi();

  // Esc: leave the field, then drop highlighted words, then the stage pick;
  // only with nothing left does it close the editor (returns false).
  useEffect(() => {
    if (!escapeRef) return;
    escapeRef.current = () => {
      const active = document.activeElement;
      const { wordSelection, stageSelection } = storeApi.getState();
      const step = editorEscapeStep({ typing: isTypingTarget(active), wordSelection: !!wordSelection, stageSelection: !!stageSelection });
      if (step === "close") return false;
      if (step === "leave-field") (active as HTMLElement | null)?.blur?.();
      else if (step === "drop-words") storeApi.getState().setWordSelection(null);
      else storeApi.getState().setStageSelection(null);
      trackUsage("clip-editor:kept-open:escape", brand);
      return true;
    };
    return () => {
      escapeRef.current = null;
    };
  }, [escapeRef, storeApi, brand]);

  // A press outside closes the editor only while nothing has changed since
  // this idea opened (src/lib/clip-editor/dismiss.ts). A doc recovered from
  // this browser's backup differs from the saved one, so it counts as touched.
  const openedDoc = useRef(storeApi.getState().doc);
  useEffect(() => {
    if (!untouchedRef) return;
    untouchedRef.current = () => {
      const { doc: current, savedDoc } = storeApi.getState();
      return current === openedDoc.current && current === savedDoc;
    };
    return () => {
      untouchedRef.current = null;
    };
  }, [untouchedRef, storeApi]);
  // View-only (no edit access to this brand): the editor opens like a
  // conflicted copy — everything plays and reads, nothing edits or saves.
  const viewOnly = !useCanEditBrand(brand);
  const doc = useEditor((s) => s.doc);
  const saveState = useEditor((s) => s.saveState);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const apply = useEditor((s) => s.apply);
  const undo = useEditor((s) => s.undo);
  const redo = useEditor((s) => s.redo);

  const [engine] = useState(() => new PlaybackEngine());
  const [busy, setBusy] = useState<null | "fillers" | "export" | "kill">(null);
  const [killOpen, setKillOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const stitchMoments = useStitchMoments({
    clipIdeaId: session.clipIdea.id,
    initial: session.supportingMoments ?? [],
    pending: session.stitchPending ?? false,
  });
  // X / Facebook feed posts lead with the copy; everywhere else the cut comes first.
  const postFirst = session.post?.postType === "x" || session.post?.postType === "facebook_post";
  const [tab, setTab] = useState<"clip" | "post">(postFirst ? "post" : "clip");
  const [postDrafting, setPostDrafting] = useState(session.post?.state === "drafting");

  const plan = useMemo(() => compileRenderPlan(doc, session.words), [doc, session.words]);
  // Review notes from the content page (M3), carried from the render they
  // were left on onto this draft's timeline.
  const [noteList, setNoteList] = useState(session.reviewNotes?.notes ?? []);
  const renderedPlan = useMemo(() => {
    const d = session.reviewNotes?.renderedDoc;
    return d ? compileRenderPlan(d, session.words) : null;
  }, [session.reviewNotes, session.words]);
  const notes = useMemo<TimelineNote[]>(
    () => noteList.map((n) => ({ ...n, outSec: placeNoteOnDraft(renderedPlan, plan, n.atSeconds) })),
    [noteList, renderedPlan, plan],
  );
  const resolveNote = async (id: string) => {
    const prev = noteList;
    setNoteList((ns) => ns.filter((n) => n.id !== id));
    try {
      const res = await fetch(`/api/comments/${id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resolved: true }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      trackUsage("comments:resolve", brand);
    } catch {
      setNoteList(prev);
      toast.error("Couldn't mark that note done");
    }
  };
  const framing = useFraming(engine, plan, doc);
  const scene = useMemo(() => resolveScene(plan), [plan]);
  const view = useMemo(() => buildTranscriptView(doc, session.words), [doc, session.words]);
  const carriedCount = session.carriedFixes?.length ?? 0;
  useEffect(() => {
    if (carriedCount > 0) trackUsage("clip-editor:carried-fixes", brand);
  }, [carriedCount, brand]);
  // An edit opened before: fixes made in other clips since are offered, not
  // applied (fix-names-once M2). Applying adds only words this clip hasn't
  // corrected, through `apply` — so it's one undo step like any edit.
  const offer = session.offeredFixes ?? null;
  const [offerApplied, setOfferApplied] = useState(false);
  const brandOffered = offer?.fromBrand ?? false;
  useEffect(() => {
    if (brandOffered) trackUsage("clip-editor:brand-spellings", brand);
  }, [brandOffered, brand]);
  const applyOffer = () => {
    if (!offer) return;
    apply((d) => ({ ...d, wordEdits: { ...offer.wordEdits, ...d.wordEdits } }));
    setOfferApplied(true);
    trackUsage(offer.fromBrand ? "clip-editor:brand-spellings:apply" : "clip-editor:carried-fixes:apply", brand);
  };
  const speakerLabels = useMemo<SpeakerLabels>(() => {
    const list = session.speakers ?? [];
    if (list.length < 2) return {}; // one voice → labels are noise
    return Object.fromEntries(
      list.map((s, i) => [s.id, { label: speakerLabel(s, i), className: speakerColor(i).text }]),
    );
  }, [session.speakers]);
  const locked = saveState === "conflict" || viewOnly;
  // clip-trim M4: on ideas written before the writer learned this format's
  // opening cut, one click cuts the run-up to the nearest sentence start.
  // Follows the doc, so undo (or cutting the opening by hand) settles it.
  const runUpHabit = session.runUpHabit ?? null;
  const skip = useMemo(
    () => (runUpHabit ? runUpSkip(session.clipIdea, doc, session.words, runUpHabit.headSec) : null),
    [runUpHabit, session.clipIdea, doc, session.words],
  );
  const skipRunUp = () => {
    if (!skip) return;
    apply((d) => ({
      ...d,
      sections: d.sections.map((s) => (s.id === skip.sectionId ? addRemoval(s, skip.range, "manual") : s)),
    }));
    trackUsage("clip-editor:skip-run-up", brand);
  };
  const isReExport = session.clipIdea.status !== "suggested";

  useEffect(() => {
    engine.setPlan(plan);
  }, [engine, plan]);

  // ── Saving ───────────────────────────────────────────────────────────────
  // One save in flight at a time; a save requested mid-flight runs after it.
  const saveChain = useRef<Promise<boolean>>(Promise.resolve(true));
  // Opening an idea stores nothing (watch-the-moment M4): the edit row is
  // written by the first save. Export needs it stored even when nothing was
  // changed, so `ensureStored` sends the untouched default once.
  const stored = useRef(session.edit.id != null);
  const save = useCallback((ensureStored = false): Promise<boolean> => {
    if (viewOnly) return Promise.resolve(false);
    saveChain.current = saveChain.current.then(async () => {
      const { doc: current, savedDoc, revision, saveState: state } = storeApi.getState();
      if (state === "conflict") return false;
      if (current === savedDoc && (stored.current || !ensureStored)) {
        // Nothing to send (e.g. an edit was undone before the autosave
        // fired) — but still settle the indicator.
        storeApi.getState().markSaved(current, revision);
        return true;
      }
      storeApi.getState().markSaving();
      try {
        const res = await fetch(`/api/clip-ideas/${session.clipIdea.id}/editor`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ revision, doc: current }),
        });
        if (res.status === 409) {
          storeApi.getState().markSaveFailed("conflict");
          return false;
        }
        if (!res.ok) {
          storeApi.getState().markSaveFailed("error");
          return false;
        }
        const json = (await res.json()) as { revision: number };
        stored.current = true;
        storeApi.getState().markSaved(current, json.revision);
        return true;
      } catch {
        storeApi.getState().markSaveFailed("error");
        return false;
      }
    });
    return saveChain.current;
  }, [session.clipIdea.id, storeApi, viewOnly]);

  useEffect(() => {
    if (saveState !== "dirty") return;
    const t = setTimeout(() => void save(), AUTOSAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [doc, saveState, save]);

  // Closing the dialog unmounts us — don't lose the last second of edits.
  useEffect(() => () => void save(), [save]);

  // A peek: an idea opened with nothing stored, closed (or left by ‹ ›) with
  // nothing changed. Nothing is written for it any more (watch-the-moment
  // M4), so the mark is how docs/build/sql/moment-peeks.sql still counts them.
  useEffect(
    () => () => {
      const { doc: current, savedDoc } = storeApi.getState();
      if (!stored.current && !viewOnly && current === savedDoc) trackUsage("clip-editor:peek", brand);
    },
    [storeApi, brand, viewOnly],
  );

  // ── Not losing work ─────────────────────────────────────────────────────
  // 1. While the server doesn't have the current doc, keep a copy in this
  //    browser (restored on next open — see local-backup.ts).
  useEffect(() => {
    if (saveState === "saved") return clearBackup(session.clipIdea.id);
    if (saveState === "conflict") return;
    const { revision } = storeApi.getState();
    const t = setTimeout(() => writeBackup(session.clipIdea.id, revision, doc), 250);
    return () => clearTimeout(t);
  }, [doc, saveState, session.clipIdea.id, storeApi]);

  // 2. Leaving the page with unsaved edits: send them with `keepalive` (the
  //    request outlives the page) and, if the tab is being closed outright,
  //    let the browser ask first.
  useEffect(() => {
    const flush = () => {
      const { doc: current, savedDoc, revision, saveState: state } = storeApi.getState();
      if (viewOnly || current === savedDoc || state === "conflict") return;
      void fetch(`/api/clip-ideas/${session.clipIdea.id}/editor`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision, doc: current }),
        keepalive: true,
      }).catch(() => {});
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const { doc: current, savedDoc } = storeApi.getState();
      if (current === savedDoc) return;
      flush();
      e.preventDefault();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [session.clipIdea.id, storeApi, viewOnly]);

  const saveAndClose = async () => {
    if (viewOnly) return onClose();
    if (!(await save()) && storeApi.getState().saveState !== "conflict") {
      toast.error("Couldn't save your draft", {
        description: "Your edits are kept in this browser — check your connection and try again.",
      });
      return;
    }
    onClose();
  };

  // ── Keyboard ─────────────────────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        if (typing || viewOnly) return; // leave native text undo alone
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (typing) return;
      if (e.code === "Space") {
        // Space is play/pause everywhere, as in any editor — even when a
        // button still has focus from the last click.
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur?.();
        engine.toggle();
        return;
      }
      // Arrow keys nudge whatever is selected on the stage (⇧ for bigger
      // steps); ⌫ removes an added text or logo layer — but never while
      // transcript words are highlighted, where ⌫ means "cut these words".
      const { stageSelection, wordSelection, doc: current } = storeApi.getState();
      if (!stageSelection || viewOnly || storeApi.getState().saveState === "conflict") return;
      const arrow = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
      if (arrow) {
        e.preventDefault();
        const step = e.shiftKey ? 2 : 0.5;
        const [dx, dy] = [arrow[0] * step, arrow[1] * step];
        const clamp = (n: number) => Math.max(0, Math.min(100, n));
        if (stageSelection.kind === "video") {
          const playing = plan.segments[engine.snapshot().segmentIndex]?.sectionId ?? null;
          const f = framingFor(current, storeApi.getState().sceneSelection, playing);
          const v = f.video;
          const pans = v.fit === "cover" || v.scalePct > 100;
          apply(
            f.patch({
              ...(v.fit === "contain" ? { yPct: clamp(v.yPct + dy) } : v.scalePct > 100 ? { panYPct: clamp(v.panYPct - dy) } : {}),
              ...(pans ? { panXPct: clamp(v.panXPct - dx) } : {}),
            }),
            "nudge-video",
          );
        } else {
          const id = stageSelection.id;
          apply(commands.patchLayer(id, (l) => ({ ...l, xPct: clamp(l.xPct + dx), yPct: clamp(l.yPct + dy) })), `nudge-${id}`);
        }
        return;
      }
      if ((e.key === "Backspace" || e.key === "Delete") && stageSelection.kind === "layer" && !wordSelection) {
        const layer = current.layers.find((l) => l.id === stageSelection.id);
        if (layer && (layer.type === "image" || (layer.type === "text" && layer.role !== "hook"))) {
          e.preventDefault();
          apply(commands.removeLayer(layer.id));
          storeApi.getState().setStageSelection(null);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine, plan, undo, redo, apply, storeApi, viewOnly]);

  // ── Bulk clean-up ────────────────────────────────────────────────────────
  const fillerCount = doc.sections.reduce(
    (n, s) => n + s.removals.filter((r) => r.reason === "filler").length,
    0,
  );
  const silenceCount = doc.sections.reduce(
    (n, s) => n + s.removals.filter((r) => r.reason === "silence").length,
    0,
  );

  const removeFillers = async () => {
    setBusy("fillers");
    try {
      const res = await fetch(`/api/clip-ideas/${session.clipIdea.id}/editor/fillers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ranges: doc.sections.filter(isSourceSection).map((s) => ({ startSec: s.startSec, endSec: s.endSec })),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        fillerIndexes?: number[];
        error?: string;
      };
      if (!res.ok || !json.fillerIndexes) {
        toast.error(json.error ?? "Couldn't detect filler words");
        return;
      }
      const fillers = new Set(json.fillerIndexes);
      let found = 0;
      apply((d) => {
        let next: ClipEditDoc = d;
        const plain = view.words.map((w) => w.word);
        // Consecutive fillers become ONE cut, so "um, uh, like" is a single
        // clean removal rather than three slivers. A run never crosses from
        // one part of the clip into another.
        let runStart = -1;
        for (let i = 0; i <= view.words.length; i++) {
          const w = view.words[i];
          const prev = view.words[i - 1];
          const isFiller = !!w && w.state === "kept" && fillers.has(w.word.index);
          const continues = isFiller && runStart >= 0 && prev?.sectionId === w.sectionId;
          if (runStart >= 0 && !continues) {
            const range = rangeForWordRun(plain, runStart, i - 1);
            const sectionId = view.words[runStart].sectionId;
            if (range && sectionId) {
              next = commands.remove(sectionId, [range], "filler")(next);
              found += i - runStart;
            }
            runStart = -1;
          }
          if (isFiller && runStart < 0) runStart = i;
        }
        return next;
      });
      if (found === 0) toast.message("No filler words found in this clip");
      else toast.success(`Removed ${found} filler word${found === 1 ? "" : "s"}`);
    } finally {
      setBusy(null);
    }
  };

  const removeSilences = () => {
    let found = 0;
    apply((d) =>
      d.sections.reduce((acc, section) => {
        // An uploaded clip's pauses come from its own words (none until
        // it's transcribed).
        const slot = d.media.findIndex((m) => m.id === section.mediaId);
        const words = isSourceSection(section) ? session.words : slot >= 0 ? mediaEditorWords(d.media[slot], slot) : [];
        const silences = findSilences(words, section);
        found += silences.length;
        return commands.remove(section.id, silences, "silence")(acc);
      }, d),
    );
    if (found === 0) toast.message("No long pauses in this clip");
  };

  const saveLook = async () => {
    const res = await fetch(`/api/clip-ideas/${session.clipIdea.id}/editor/look`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ look: lookFromDoc(storeApi.getState().doc) }),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string; format?: { name: string } };
    if (!res.ok) toast.error(json.error ?? "Couldn't save the look");
    else toast.success(`Saved as the "${json.format?.name}" look`, { description: "New clips of this format start from it. Manage it on the format page." });
  };

  // ── Export / kill ────────────────────────────────────────────────────────
  const exportClip = async () => {
    setBusy("export");
    let navigating = false;
    try {
      if (!(await save(true))) {
        toast.error("Couldn't save your edits — export cancelled");
        return;
      }
      const res = await fetch(`/api/clip-ideas/${session.clipIdea.id}/editor/export`, {
        method: "POST",
      });
      const json = (await res.json().catch(() => ({}))) as {
        productionItemId?: string;
        brand?: string;
        error?: string;
      };
      if (!res.ok || !json.productionItemId) {
        toast.error(json.error ?? `Export failed (${res.status})`);
        return;
      }
      // Straight to the clip's page. Deliberately NOT closing the dialog or
      // refreshing the queue first: both re-render the queue underneath and
      // read as "bounced back to the queue" while the next page loads. The
      // editor stays up (with a "Opening your clip…" cover) until the route
      // change unmounts it. The content page's status chip takes over from
      // here — it shows the render progress.
      const target = `/${json.brand ?? brand}/content/${json.productionItemId}`;
      if (window.location.pathname === target) {
        // Re-export from the clip's own page: there is nowhere to go, and a
        // push to the current URL would never unmount us (the cover would
        // hang). Just close; the page's status chip picks up the new render.
        onDone();
        onClose();
        return;
      }
      navigating = true;
      setLeaving(true);
      router.push(target);
    } finally {
      // Keep the button busy while the next page loads — re-enabling it would
      // invite a second export.
      if (!navigating) setBusy(null);
    }
  };

  const killIdea = async (reason: string | null) => {
    setBusy("kill");
    try {
      const res = await fetch(`/api/clip-ideas/${session.clipIdea.id}/triage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "kill", killReason: reason }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        toast.error(json?.error ?? `Failed (${res.status})`);
        return;
      }
      setKillOpen(false);
      onDone();
      onClose();
    } finally {
      setBusy(null);
    }
  };

  const originalSec = session.clipIdea.endSec - session.clipIdea.startSec;
  const vertical = doc.canvas.height > doc.canvas.width;

  return (
    <>
      {/* Header */}
      <div className="flex shrink-0 items-center gap-3 border-b border-border px-5 py-3 pr-12">
        <DialogTitle className="text-base font-semibold">{postFirst ? "The Post" : "The Clip"}</DialogTitle>
        {session.clipIdea.targetFormat && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
            {session.clipIdea.targetFormat}
          </span>
        )}
        <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-sky-800 dark:bg-sky-950 dark:text-sky-300">
          Editor beta
        </span>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {fmtDuration(plan.durationSec)}
          {Math.abs(plan.durationSec - originalSec) >= 0.5 && (
            <span className="ml-1 opacity-70">
              (was {fmtDuration(originalSec)})
            </span>
          )}
        </span>
        {session.post && (
          <div role="tablist" aria-label="Editor tabs" className="ml-4 flex items-center rounded-lg bg-muted p-[3px] text-xs">
            {(postFirst ? (["post", "clip"] as const) : (["clip", "post"] as const)).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={cn(
                  "flex h-6 items-center gap-1.5 rounded-md px-3 font-medium transition-colors",
                  tab === t ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t === "post" ? "Post" : postFirst ? "Video" : "Clip"}
                {t === "post" && postDrafting && <Loader2Icon className="size-3 animate-spin" />}
              </button>
            ))}
          </div>
        )}
        <div className="ml-auto flex items-center gap-1">
          {nav && <IdeaNavButtons nav={nav} />}
          <details className="relative">
            <summary className="flex size-7 cursor-pointer list-none items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" title="Aspect ratio" aria-label="Aspect ratio">
              {vertical ? <RectangleVerticalIcon className="size-4" /> : <RectangleHorizontalIcon className="size-4" />}
            </summary>
            <div className="absolute right-0 top-full z-30 mt-1 w-60 rounded-lg border border-border bg-popover p-1 text-sm shadow-lg" onClick={(e) => ((e.currentTarget.closest("details") as HTMLDetailsElement).open = false)}>
              {ASPECT_OPTIONS.map((o) => (
                <button
                  key={o.aspect}
                  type="button"
                  disabled={locked}
                  onClick={() => apply(commands.setAspect(o.aspect))}
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-muted disabled:opacity-50"
                >
                  <CheckIcon className={cn("size-3.5 shrink-0", aspectOfCanvas(doc.canvas) !== o.aspect && "invisible")} />
                  <span className="flex flex-1 flex-col">
                    <span>{o.label}</span>
                    <span className="text-[11px] text-muted-foreground">{o.hint}</span>
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">{o.aspect}</span>
                </button>
              ))}
            </div>
          </details>
          <details className="relative">
            <summary className="flex size-7 cursor-pointer list-none items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" title="Options" aria-label="Options">
              <MoreHorizontalIcon className="size-4" />
            </summary>
            <div className="absolute right-0 top-full z-30 mt-1 w-72 rounded-lg border border-border bg-popover p-1 text-sm shadow-lg" onClick={(e) => ((e.currentTarget.closest("details") as HTMLDetailsElement).open = false)}>
              {session.clipIdea.targetFormat && (
                <button
                  type="button"
                  disabled={busy !== null || viewOnly}
                  title={`Make this edit's fonts, caption style, hook position and video inset the starting point for every new "${session.clipIdea.targetFormat}" clip — what a Descript pack did. The cut stays this clip's.`}
                  onClick={() => void saveLook()}
                  className="flex w-full flex-col items-start gap-0.5 rounded px-2 py-1.5 text-left hover:bg-muted disabled:opacity-50"
                >
                  <span className="flex items-center gap-2"><LayoutTemplateIcon className="size-3.5 text-muted-foreground" /> Save look as the format&apos;s template</span>
                  <span className="pl-5.5 text-[11px] text-muted-foreground">
                    {session.formatLook
                      ? `“${session.clipIdea.targetFormat}” has a look${session.formatLook.savedAt ? ` (saved ${new Date(session.formatLook.savedAt).toLocaleDateString()})` : ""} — this replaces it.`
                      : `“${session.clipIdea.targetFormat}” has no look yet — new clips use the default layout.`}
                  </span>
                </button>
              )}
              {session.formatLook && (
                <a href={`/${brand}/formats/${session.formatLook.formatId}`} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-muted">
                  <ExternalLinkIcon className="size-3.5 text-muted-foreground" /> Open the format page
                </a>
              )}
              <button type="button" onClick={() => { void navigator.clipboard.writeText(window.location.href); toast.success("Link copied"); }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-muted">
                <LinkIcon className="size-3.5 text-muted-foreground" /> Copy link to this clip
              </button>
            </div>
          </details>
          <SaveIndicator state={saveState} onRetry={() => void save()} />
          <IconButton label="Undo (⌘Z)" disabled={!canUndo || locked} onClick={undo}>
            <Undo2Icon className="size-4" />
          </IconButton>
          <IconButton label="Redo (⇧⌘Z)" disabled={!canRedo || locked} onClick={redo}>
            <Redo2Icon className="size-4" />
          </IconButton>
        </div>
      </div>

      {viewOnly && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/60 px-5 py-2 text-xs text-muted-foreground">
          <AlertTriangleIcon className="size-3.5" />
          View only — you don&apos;t have edit access to this brand, so changes are off.
        </div>
      )}
      {locked && !viewOnly && (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-200 bg-amber-50 px-5 py-2 text-xs text-amber-900">
          <AlertTriangleIcon className="size-3.5" />
          This clip was changed in another tab, so this copy is out of date.
          <button
            type="button"
            className="font-medium underline"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </div>
      )}

      {/* Workspace */}
      <div
        className={cn(
          "grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-5 px-5 py-4",
          // Vertical canvas: the stage is as tall as the workspace and its
          // width follows from the aspect ratio. Landscape: it takes a share
          // of the width instead. The Post tab is the post pane alone — the
          // clip plays INSIDE its platform mock (the stage's preview variant).
          tab === "post"
            ? "grid-cols-[minmax(0,1fr)]"
            : vertical
              ? "grid-cols-[minmax(0,1fr)_auto_280px]"
              : "grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_280px]",
        )}
      >
        <div className={cn("flex min-h-0 min-w-0 flex-col", tab !== "clip" && "hidden")}>
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <h3 className="mr-auto text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Transcript
            </h3>
            {fillerCount > 0 ? (
              <ToolButton disabled={locked} onClick={() => apply(commands.restoreAll("filler"))}>
                Restore {fillerCount} filler cut{fillerCount === 1 ? "" : "s"}
              </ToolButton>
            ) : (
              <ToolButton disabled={locked || busy !== null} onClick={() => void removeFillers()}>
                {busy === "fillers" ? (
                  <Loader2Icon className="size-3 animate-spin" />
                ) : (
                  <SparklesIcon className="size-3" />
                )}
                Remove filler words
              </ToolButton>
            )}
            {silenceCount > 0 ? (
              <ToolButton disabled={locked} onClick={() => apply(commands.restoreAll("silence"))}>
                Restore {silenceCount} pause{silenceCount === 1 ? "" : "s"}
              </ToolButton>
            ) : (
              <ToolButton disabled={locked} onClick={removeSilences}>
                <TimerOffIcon className="size-3" />
                Remove pauses
              </ToolButton>
            )}
          </div>
          {session.wordsSynthetic && (
            <p className="mb-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
              This source only has caption-level timing, so word cuts are
              approximate. Re-run the transcript for frame-accurate edits.
            </p>
          )}
          {carriedCount > 0 && (
            <p data-testid="carried-fixes" className="mb-2 truncate text-[11px] text-muted-foreground" title="Fixed in another clip of this video — click a word to change it">
              Spelling from this video&apos;s other clips: {session.carriedFixes.join(", ")}
            </p>
          )}
          {offer && (
            <p data-testid="offered-fixes" className="mb-2 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              <span
                className="truncate"
                title={
                  offer.fromBrand
                    ? "Fixed in clips of two or more other videos of this brand"
                    : "Fixed in another clip of this video since this one was opened"
                }
              >
                {offer.fromBrand
                  ? offerApplied ? "Spelling from your team\u2019s other clips: " : "Your team\u2019s other clips spell: "
                  : offerApplied ? "Spelling from this video\u2019s other clips: " : "Other clips of this video spell: "}
                {offer.names.join(", ")}
              </span>
              {!offerApplied && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={applyOffer}
                  className="shrink-0 font-medium text-foreground underline underline-offset-2 hover:text-primary disabled:opacity-50"
                >
                  Apply {offer.names.length === 1 ? "fix" : `${offer.names.length} fixes`}
                </button>
              )}
            </p>
          )}
          {skip && runUpHabit && (
            <p data-testid="skip-run-up" className="mb-2 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              <span
                className="truncate"
                title={`Editors cut the opening on ${runUpHabit.headCut} of the last ${runUpHabit.clips} edited clips of this format (median ${runUpHabit.headSec}s). This cuts to the sentence start nearest that — undo brings it back.`}
              >
                Editors usually cut ~{runUpHabit.headSec}s off the start of this format.
              </span>
              <button
                type="button"
                disabled={locked}
                onClick={skipRunUp}
                className="shrink-0 font-medium text-foreground underline underline-offset-2 hover:text-primary disabled:opacity-50"
              >
                Skip the first {Math.round(skip.range.endSec - skip.range.startSec)}s
              </button>
            </p>
          )}
          <StitchSuggestions
            moments={stitchMoments}
            doc={doc}
            apply={apply}
            locked={locked}
            brand={brand}
          />
          <TranscriptEditor
            view={view}
            doc={doc}
            plan={plan}
            engine={engine}
            speakers={speakerLabels}
            readOnly={locked}
          />
        </div>

        {/* One stage at a time — the engine drives a single pair of <video>s. */}
        {tab !== "post" && (
          <div
            className={cn("min-h-0 min-w-0", vertical && "h-full")}
            style={vertical ? { aspectRatio: `${doc.canvas.width} / ${doc.canvas.height}` } : undefined}
          >
            <Stage plan={plan} scene={scene} engine={engine} videoUrl={session.source.videoUrl} brand={brand} readOnly={viewOnly} />
          </div>
        )}

        <Inspector
          doc={doc}
          framing={framing}
          disabled={locked}
          brand={brand}
          className={tab !== "clip" ? "hidden" : undefined}
          titles={
            session.clipIdea.onScreenTitle?.trim()
              ? { clipIdeaId: session.clipIdea.id, aiTitle: session.clipIdea.onScreenTitle.trim(), stored: session.clipIdea.titleOptions ?? null }
              : null
          }
        />

        {session.post && (
          <div className={cn("mx-auto h-full min-h-0 w-full min-w-0 max-w-4xl", tab !== "post" && "hidden")}>
            <PostPane
              post={session.post}
              brand={brand}
              onDraftingChange={setPostDrafting}
              beforeRedraft={save}
              mediaOverride={
                tab === "post" ? <Stage plan={plan} scene={scene} engine={engine} videoUrl={session.source.videoUrl} brand={brand} variant="preview" readOnly={viewOnly} /> : undefined
              }
            />
          </div>
        )}
      </div>

      <div className={cn("shrink-0 px-5", tab === "post" && "hidden")}>
        <Transport
          plan={plan}
          engine={engine}
          sections={doc.sections}
          words={session.words}
          videoUrl={session.source.videoUrl}
          uploadItemId={session.source.productionItemId}
          readOnly={locked}
          notes={notes}
          onResolveNote={viewOnly ? undefined : (id) => void resolveNote(id)}
        />
      </div>

      {/* Footer */}
      <div className="flex shrink-0 items-center justify-between px-5 py-3">
        {isReExport ? (
          <a
            href={`/${brand}/content/${session.clipIdea.acceptedProductionItemId ?? ""}`}
            className="text-sm font-medium text-sky-700 hover:underline"
          >
            View content →
          </a>
        ) : (
          <button
            type="button"
            onClick={() => setKillOpen(true)}
            disabled={busy !== null || viewOnly}
            className="text-sm text-red-600 hover:text-red-700 disabled:opacity-50"
          >
            Kill idea
          </button>
        )}
        <div className="flex items-center gap-2">
          {isReExport && notes.length > 0 && (
            <span data-testid="export-closes-notes" className="text-xs text-muted-foreground">
              Re-exporting marks {notes.length} open {notes.length === 1 ? "note" : "notes"} done
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => void saveAndClose()}
            disabled={busy === "export"}
            title="Your edits save automatically as a draft — reopen this idea from the queue to keep going"
          >
            {isReExport || viewOnly ? "Close" : "Save draft & close"}
          </Button>
          <Button
            type="button"
            onClick={() => void exportClip()}
            disabled={busy !== null || locked || plan.totalFrames === 0}
            title={viewOnly ? "View only — you don't have edit access to this brand" : undefined}
          >
            {busy === "export" && <Loader2Icon className="mr-1.5 size-3.5 animate-spin" />}
            {postFirst ? (isReExport ? "Re-export post" : "Export post") : isReExport ? "Re-export clip" : "Export clip"}
          </Button>
        </div>
      </div>

      {leaving && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-3 rounded-xl bg-background/85 backdrop-blur-sm">
          <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
          <span className="text-sm font-medium">Opening your clip…</span>
        </div>
      )}

      <KillIdeaDialog
        open={killOpen}
        onOpenChange={setKillOpen}
        title={session.clipIdea.hook}
        saving={busy === "kill"}
        onConfirm={killIdea}
      />
    </>
  );
}

function SaveIndicator({
  state,
  onRetry,
}: {
  state: "saved" | "dirty" | "saving" | "error" | "conflict";
  onRetry: () => void;
}) {
  if (state === "error") {
    return (
      <button type="button" onClick={onRetry} className="mr-2 text-xs font-medium text-red-600 hover:underline">
        Save failed — retry
      </button>
    );
  }
  return (
    <span className="mr-2 flex items-center gap-1 text-xs text-muted-foreground">
      {state === "saved" ? (
        <>
          <CheckIcon className="size-3" /> Draft saved
        </>
      ) : state === "conflict" ? (
        "Out of date"
      ) : (
        <>
          <Loader2Icon className="size-3 animate-spin" /> Saving draft…
        </>
      )}
    </span>
  );
}

function IconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

function ToolButton({
  disabled,
  onClick,
  children,
}: {
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium transition-colors hover:bg-muted disabled:opacity-50"
    >
      {children}
    </button>
  );
}

/** "‹ 3 of 12 ›" — move to the queue's previous / next clip idea. Leaving
 *  saves like closing does (EditorRoot flushes the draft on unmount). */
function IdeaNavButtons({ nav }: { nav: IdeaNav }) {
  const go = (id: string | null) => {
    if (!id) return;
    trackUsage("clip-editor:next-idea");
    nav.onGo(id);
  };
  // `[` / `]` like Frame.io's previous / next asset — never while typing.
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== "[" && e.key !== "]")) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      e.preventDefault();
      goRef.current(e.key === "[" ? nav.prev : nav.next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav.prev, nav.next]);
  const btn =
    "flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30";
  return (
    <div className="mr-1 flex items-center gap-0.5" aria-label="Clip ideas in the queue">
      <button type="button" className={btn} disabled={!nav.prev} onClick={() => go(nav.prev)} title="Previous idea in the queue ( [ )" aria-label="Previous idea">
        <ChevronLeftIcon className="size-4" />
      </button>
      <span className="min-w-12 text-center font-mono text-xs tabular-nums text-muted-foreground">
        {nav.position} of {nav.total}
      </span>
      <button type="button" className={btn} disabled={!nav.next} onClick={() => go(nav.next)} title="Next idea in the queue ( ] )" aria-label="Next idea">
        <ChevronRightIcon className="size-4" />
      </button>
    </div>
  );
}
