"use client";

// Floating note box rendered inside Board's `relative` overlay (Step 5).
//
// PRIVACY RULE — transcription (and mistake_type) render ONLY for the tutor
// (isTutor === true). Students only ever see the SharedNote subset:
// verdict, title, explanation.
//
// All pointer events stopPropagation() so dragging/ clicking a note never
// draws on the canvas underneath.

import { useEffect, useRef, useState } from "react";
import type { ReviewVerdict } from "@/lib/ai"; // type-only (server module)
import { DEFAULT_CAMERA, screenToWorld, worldToScreen } from "@/lib/board-types";
import type { Camera } from "@/lib/board-types";
import { getChapters } from "@/lib/chapters";
import type { NoteItem, RoomStudent } from "@/lib/note-types";

const MIN_W = 200;
const MAX_W = 480;
const MIN_H = 120;
const MAX_H = 420;

const VERDICT_LABEL: Record<ReviewVerdict, string> = {
  correct: "Looks right",
  possible_mistake: "Possible mistake",
  not_sure: "Not sure",
};

const VERDICT_PILL_CLASS: Record<ReviewVerdict, string> = {
  correct: "bg-[#E5F2E8] text-[#2F6842]",
  possible_mistake: "bg-[#FBE2DC] text-[#B03A24]",
  not_sure: "bg-[#EFE7DD] text-[#6B5D52]",
};

function EyeSlashIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-3.5 w-3.5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
      <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
      <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
      <line x1="1" y1="1" x2="23" y2="23" />
    </svg>
  );
}

export interface NoteBoxProps {
  note: NoteItem;
  camera?: Camera;
  isTutor: boolean;
  /** Tutor: note not yet shared. Student: always treated as shared. */
  shared: boolean;
  sharing: boolean;
  onDismiss: (note: NoteItem) => void;
  onShare: (note: NoteItem) => void;
  onSaveToVault?: (note: NoteItem) => void;
  onLocalChange: (id: string, patch: Partial<Pick<NoteItem, "x" | "y" | "w" | "h" | "minimized" | "savedToVault">>) => void;
  // ---- Tutor Save-to-Vault props (Step 6) ----
  roomSubject?: string;
  roomForm?: number;
  roomChapter?: string;
  /** Joined students, most recent first. */
  students?: RoomStudent[];
  savingToVault?: boolean;
  saveToVaultError?: string | null;
  onConfirmSaveToVault?: (
    note: NoteItem,
    payload: { studentId: string; chapter: string; noteText: string }
  ) => Promise<boolean>;
}

export default function NoteBox({
  note,
  camera = DEFAULT_CAMERA,
  isTutor,
  shared,
  sharing,
  onDismiss,
  onShare,
  onSaveToVault,
  onLocalChange,
  roomSubject,
  roomForm,
  roomChapter,
  students = [],
  savingToVault = false,
  saveToVaultError = null,
  onConfirmSaveToVault,
}: NoteBoxProps) {
  const titleBarRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    noteX: number;
    noteY: number;
  } | null>(null);
  const resizeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    noteW: number;
    noteH: number;
  } | null>(null);

  const [dragging, setDragging] = useState(false);
  const [viewport, setViewport] = useState<{ w: number; h: number }>({
    w: 0,
    h: 0,
  });

  useEffect(() => {
    function updateViewport() {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    }
    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);

  // ---- Save-to-Vault inline bar state (tutor only) ----
  const [vaultOpen, setVaultOpen] = useState(false);
  const [vaultStudentId, setVaultStudentId] = useState("");
  const [vaultChapter, setVaultChapter] = useState("");
  const [vaultNoteText, setVaultNoteText] = useState("");

  const canSaveToVault = Boolean(
    onConfirmSaveToVault && note.cropDataUrl && !note.savedToVault
  );

  // Chapter options for the dropdown: lib/chapters.ts order, plus the room
  // chapter / AI chapter_guess if not in the list.
  const chapterOptions: string[] = (() => {
    const base = roomSubject
      ? [...getChapters(roomSubject, roomForm ?? 4)]
      : [];
    for (const extra of [roomChapter, note.result.chapter_guess]) {
      if (extra && !base.includes(extra)) base.push(extra);
    }
    return base;
  })();

  // Open the bar: prefill note text + defaults (re-run whenever the tutor
  // re-opens it so edits don't persist across open/close cycles).
  useEffect(() => {
    if (!vaultOpen) return;
    setVaultStudentId(students[0]?.studentId ?? "");
    setVaultChapter(roomChapter ?? chapterOptions[0] ?? "");
    setVaultNoteText(`${note.result.title}\n${note.result.explanation}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vaultOpen]);

  // If the member list was empty when the bar opened (and a reload was
  // triggered), default the selector once students arrive.
  useEffect(() => {
    if (vaultOpen && vaultStudentId === "" && students.length > 0) {
      setVaultStudentId(students[0].studentId);
    }
  }, [vaultOpen, vaultStudentId, students]);

  async function handleVaultSave() {
    if (!onConfirmSaveToVault || savingToVault) return;
    const ok = await onConfirmSaveToVault(note, {
      studentId: vaultStudentId,
      chapter: vaultChapter,
      noteText: vaultNoteText,
    });
    if (ok) setVaultOpen(false);
  }

  function stop(e: React.SyntheticEvent) {
    e.stopPropagation();
  }

  const sharedStyle = shared;
  const minimized = note.minimized;

  const effectiveW =
    viewport.w > 0
      ? Math.min(note.w, Math.max(MIN_W, viewport.w - 24))
      : note.w;
  const rawTargetH = vaultOpen ? Math.max(note.h, 360) : note.h;
  const effectiveH =
    viewport.h > 0
      ? Math.min(rawTargetH, Math.max(MIN_H, viewport.h - 120))
      : rawTargetH;

  const [rawScreenX, rawScreenY] = worldToScreen(note.x, note.y, camera);
  let screenX = rawScreenX;
  let screenY = rawScreenY;
  if (viewport.w > 0 && viewport.h > 0) {
    const viewWorldW = viewport.w / camera.zoom;
    const viewWorldH = viewport.h / camera.zoom;
    const padWorld = 80 / camera.zoom;
    const rectNearViewport =
      note.rect.x + note.rect.w >= camera.x - padWorld &&
      note.rect.x <= camera.x + viewWorldW + padWorld &&
      note.rect.y + note.rect.h >= camera.y - padWorld &&
      note.rect.y <= camera.y + viewWorldH + padWorld;
    if (rectNearViewport || dragging) {
      const boxW = minimized ? Math.min(240, viewport.w - 24) : effectiveW;
      const boxH = minimized ? 56 : effectiveH;
      const maxX = Math.max(12, viewport.w - boxW - 12);
      const maxY = Math.max(12, viewport.h - boxH - 12);
      screenX = Math.min(Math.max(12, rawScreenX), maxX);
      screenY = Math.min(Math.max(12, rawScreenY), maxY);
    }
  }

  function handleTitlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    stop(e);
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, textarea, select, option, a")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const [startWorldNoteX, startWorldNoteY] = screenToWorld(
      screenX,
      screenY,
      camera
    );
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      noteX: startWorldNoteX,
      noteY: startWorldNoteY,
    };
    setDragging(true);
  }

  function handleTitlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    stop(e);
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = (e.clientX - drag.startX) / camera.zoom;
    const dy = (e.clientY - drag.startY) / camera.zoom;
    onLocalChange(note.id, { x: drag.noteX + dx, y: drag.noteY + dy });
  }

  function handleTitlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    stop(e);
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
      setDragging(false);
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  function handleResizePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    stop(e);
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      noteW: note.w,
      noteH: note.h,
    };
  }

  function handleResizePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    stop(e);
    const rz = resizeRef.current;
    if (!rz || rz.pointerId !== e.pointerId) return;
    const w = Math.min(MAX_W, Math.max(MIN_W, rz.noteW + (e.clientX - rz.startX)));
    const h = Math.min(MAX_H, Math.max(MIN_H, rz.noteH + (e.clientY - rz.startY)));
    onLocalChange(note.id, { w, h });
  }

  function handleResizePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    stop(e);
    if (resizeRef.current?.pointerId === e.pointerId) {
      resizeRef.current = null;
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  const containerClass = sharedStyle
    ? "rounded-2xl border-2 border-solid border-[#7FA488] bg-[#FFFDF9] shadow-[0_8px_28px_rgba(65,95,72,0.12)]"
    : "rounded-2xl border-2 border-dashed border-[#E0A070] bg-[#FFF1E3] shadow-[0_8px_28px_rgba(140,80,35,0.12)]";

  return (
    <div
      className={`pointer-events-auto absolute z-20 flex flex-col overflow-hidden text-sm text-[#2D241E] select-none ${
        dragging ? "cursor-grabbing" : "cursor-grab"
      } ${containerClass}`}
      style={{
        left: screenX,
        top: screenY,
        width: minimized ? "auto" : effectiveW,
        maxWidth: "calc(100vw - 24px)",
        height: minimized ? "auto" : effectiveH,
      }}
      onPointerDown={handleTitlePointerDown}
      onPointerMove={handleTitlePointerMove}
      onPointerUp={handleTitlePointerUp}
      onPointerCancel={handleTitlePointerUp}
      onClick={stop}
      onWheel={stop}
      onContextMenu={(e) => e.preventDefault()}
      role="article"
      aria-label={sharedStyle ? "Shared note" : "Private note"}
    >
      {/* Top status bar */}
      <div className="flex touch-none items-center justify-between gap-2 px-3.5 pt-2.5 pb-1 text-[11px]">
        {sharedStyle ? (
          <span className="inline-flex items-center rounded-full bg-[#E5F2E8] px-2.5 py-0.5 text-[11px] font-bold text-[#2F6842]">
            Shared
          </span>
        ) : (
          <span className="flex items-center gap-1.5 font-medium text-[#8C6A4F]">
            <EyeSlashIcon />
            Only you can see this
          </span>
        )}
        <div className="flex items-center gap-1">
          <button
            type="button"
            title={minimized ? "Expand note" : "Minimise note"}
            aria-label={minimized ? "Expand note" : "Minimise note"}
            className="shrink-0 rounded-lg px-1.5 py-0.5 text-xs leading-none text-[#7C6D60] transition-colors hover:bg-black/5 hover:text-[#2D241E]"
            onPointerDown={stop}
            onPointerUp={stop}
            onClick={(e) => {
              stop(e);
              onLocalChange(note.id, { minimized: !minimized });
            }}
          >
            {minimized ? "▣" : "—"}
          </button>
          {isTutor && (
            <button
              type="button"
              title="Delete note"
              aria-label="Delete note"
              className="shrink-0 rounded-lg px-1.5 py-0.5 text-xs leading-none text-[#A3523B] transition-colors hover:bg-[#B5532F]/10"
              onPointerDown={stop}
              onPointerUp={stop}
              onClick={(e) => {
                stop(e);
                onDismiss(note);
              }}
            >
              ×
            </button>
          )}
        </div>
      </div>

      {/* Title bar */}
      <div
        ref={titleBarRef}
        className="flex touch-none items-center gap-2 px-3.5 pb-2 pt-0.5"
      >
        <span className="min-w-0 flex-1 truncate text-[15px] font-extrabold text-[#2D241E]">
          {note.result.title}
        </span>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${VERDICT_PILL_CLASS[note.result.verdict]}`}
        >
          {VERDICT_LABEL[note.result.verdict]}
        </span>
      </div>

      {/* Body */}
      {!minimized && (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3.5 pb-2.5">
          {isTutor && note.result.transcription && (
            <div className="mb-2.5">
              <p className="text-[11px] leading-snug text-[#8A7766]">
                What the AI read. It can misread handwriting, so check this first.
              </p>
              <pre className="mt-1.5 whitespace-pre-wrap rounded-xl bg-[#F3E6D8]/80 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[#3D3129]">
                {note.result.transcription}
              </pre>
            </div>
          )}
          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-[#3D3129]">
            {note.result.explanation}
          </p>
          {isTutor && note.result.mistake_type && (
            <span className="mt-2.5 inline-block w-fit rounded-full bg-[#EFE3D6] px-2.5 py-0.5 text-[11px] font-semibold text-[#6E5C4D]">
              {note.result.mistake_type}
            </span>
          )}
        </div>
      )}

      {/* Tutor actions */}
      {!minimized && isTutor && (
        <div className="flex items-center gap-2 px-3.5 pb-3 pt-1">
          <button
            type="button"
            disabled={shared || sharing}
            className="flex-1 rounded-xl bg-[#B5532F] px-3 py-1.5 text-xs font-bold text-white shadow-xs transition-colors hover:bg-[#9E4524] disabled:cursor-default disabled:bg-[#E5F2E8] disabled:text-[#2F6842] disabled:shadow-none"
            onPointerDown={stop}
            onPointerUp={stop}
            onClick={(e) => {
              stop(e);
              if (!shared && !sharing) onShare(note);
            }}
          >
            {sharing ? "Sharing..." : shared ? "Shared" : "Share to student"}
          </button>
          <button
            type="button"
            disabled={
              note.savedToVault ||
              !note.cropDataUrl ||
              !onConfirmSaveToVault ||
              vaultOpen
            }
            title={
              !note.cropDataUrl
                ? "Only available for newly reviewed steps"
                : undefined
            }
            className="rounded-xl border border-[#E4D6C8] bg-[#FFFDF9] px-3 py-1.5 text-xs font-semibold text-[#3D3129] transition-colors hover:bg-[#F7EFE6] disabled:cursor-default disabled:border-[#EADFD3] disabled:bg-[#F5EDE4] disabled:text-[#9A8B7C]"
            onPointerDown={stop}
            onPointerUp={stop}
            onClick={(e) => {
              stop(e);
              if (canSaveToVault && !vaultOpen) {
                onSaveToVault?.(note);
                setVaultOpen(true);
              }
            }}
          >
            {note.savedToVault
              ? "Saved"
              : savingToVault
                ? "Saving..."
                : "Save to Vault"}
          </button>
          <button
            type="button"
            className="rounded-xl px-2 py-1.5 text-xs font-semibold text-[#6E5C4D] transition-colors hover:bg-black/5 hover:text-[#2D241E]"
            onPointerDown={stop}
            onPointerUp={stop}
            onClick={(e) => {
              stop(e);
              onDismiss(note);
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Inline Save-to-Vault bar (tutor only). Renders above the tutor
          actions row and scrolls with the note body so all fields stay
          reachable on small screens. */}
      {!minimized && isTutor && vaultOpen && (
        <div className="flex max-h-[60%] shrink-0 flex-col gap-2 overflow-y-auto border-t border-[#EADFD3] bg-[#FFFDF9]/95 px-3.5 py-2.5 text-xs">
          {/* Student selector */}
          {students.length === 0 ? (
            <p className="text-[#7C6D60]">
              No student has joined this room yet.
            </p>
          ) : students.length === 1 ? (
            <p className="text-[#7C6D60]">
              Saving for: <span className="font-bold text-[#2D241E]">{students[0].name}</span>
            </p>
          ) : (
            <label className="flex items-center gap-1.5">
              <span className="shrink-0 font-medium text-[#7C6D60]">Saving for:</span>
              <select
                className="min-w-0 flex-1 rounded-lg border border-[#DFD2C3] bg-white px-2 py-1 text-[#2D241E]"
                value={vaultStudentId}
                onChange={(e) => setVaultStudentId(e.target.value)}
              >
                {students.map((s) => (
                  <option key={s.studentId} value={s.studentId}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Editable note (pre-filled with title + explanation) */}
          <label className="flex flex-col gap-1">
            <span className="font-medium text-[#7C6D60]">Note (editable):</span>
            <textarea
              className="min-h-16 w-full resize-y rounded-lg border border-[#DFD2C3] bg-white px-2 py-1.5 text-[#2D241E]"
              value={vaultNoteText}
              onChange={(e) => setVaultNoteText(e.target.value)}
            />
          </label>

          {/* Chapter selector */}
          <label className="flex items-center gap-1.5">
            <span className="shrink-0 font-medium text-[#7C6D60]">Chapter:</span>
            <select
              className="min-w-0 flex-1 rounded-lg border border-[#DFD2C3] bg-white px-2 py-1 text-[#2D241E]"
              value={vaultChapter}
              onChange={(e) => setVaultChapter(e.target.value)}
            >
              {chapterOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          {note.result.chapter_guess &&
            note.result.chapter_guess !== vaultChapter && (
              <button
                type="button"
                className="w-fit rounded-lg border border-[#B5532F]/40 bg-[#FDF2EC] px-2 py-0.5 font-semibold text-[#B5532F] hover:bg-[#F9E7DF]"
                onClick={() => setVaultChapter(note.result.chapter_guess!)}
                onPointerDown={stop}
                onPointerUp={stop}
              >
                Use AI guess: {note.result.chapter_guess}
              </button>
            )}

          {saveToVaultError && (
            <p className="rounded-lg border border-[#E08A7A] bg-[#FDECE8] px-2 py-1 text-[#A63320]">
              {saveToVaultError}
            </p>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              disabled={students.length === 0 || !vaultStudentId || savingToVault}
              className="rounded-xl bg-[#B5532F] px-3 py-1 font-bold text-white transition-colors hover:bg-[#9E4524] disabled:cursor-default disabled:bg-[#E8DDD1] disabled:text-[#9A8B7C]"
              onPointerDown={stop}
              onPointerUp={stop}
              onClick={(e) => {
                stop(e);
                void handleVaultSave();
              }}
            >
              {savingToVault ? "Saving..." : "Save"}
            </button>
            <button
              type="button"
              disabled={savingToVault}
              className="rounded-xl border border-[#DFD2C3] bg-white px-3 py-1 font-semibold text-[#5C4E43] transition-colors hover:bg-[#F7EFE6] disabled:opacity-50"
              onPointerDown={stop}
              onPointerUp={stop}
              onClick={(e) => {
                stop(e);
                setVaultOpen(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Resize handle (bottom-right corner) */}
      {!minimized && (
        <div
          className="absolute bottom-0 right-0 h-4 w-4 cursor-nwse-resize"
          style={{
            background:
              "linear-gradient(135deg, transparent 0 55%, rgba(160,120,85,0.45) 55% 100%)",
          }}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerUp}
          onPointerCancel={handleResizePointerUp}
        />
      )}
    </div>
  );
}
