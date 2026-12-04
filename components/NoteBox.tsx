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
import { getChapters } from "@/lib/chapters";
import type { NoteItem, RoomStudent } from "@/lib/note-types";

const MIN_W = 200;
const MAX_W = 480;
const MIN_H = 120;
const MAX_H = 420;

const VERDICT_ICON: Record<ReviewVerdict, string> = {
  correct: "✓",
  possible_mistake: "⚠",
  not_sure: "?",
};

const VERDICT_ICON_CLASS: Record<ReviewVerdict, string> = {
  correct: "text-green-700",
  possible_mistake: "text-red-600",
  not_sure: "text-gray-500",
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

  function handleTitlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    stop(e);
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      noteX: note.x,
      noteY: note.y,
    };
    setDragging(true);
  }

  function handleTitlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    stop(e);
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const board = titleBarRef.current?.closest<HTMLElement>(".board-overlay");
    const boardW = board?.clientWidth ?? 0;
    const boardH = board?.clientHeight ?? 0;
    const dx = boardW > 0 ? (e.clientX - drag.startX) / boardW : 0;
    const dy = boardH > 0 ? (e.clientY - drag.startY) / boardH : 0;
    const x = Math.min(0.9, Math.max(0, drag.noteX + dx));
    const y = Math.min(0.9, Math.max(0, drag.noteY + dy));
    onLocalChange(note.id, { x, y });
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

  const sharedStyle = shared;
  const minimized = note.minimized;

  const containerClass = minimized
    ? sharedStyle
      ? "border-2 border-solid border-blue-600 bg-white"
      : "border-2 border-dashed border-gray-500 bg-white/85 backdrop-blur-xs"
    : sharedStyle
      ? "border-2 border-solid border-blue-600 bg-white"
      : "border-2 border-dashed border-gray-500 bg-white/85 backdrop-blur-xs";

  return (
    <div
      className={`pointer-events-auto absolute z-20 flex flex-col overflow-hidden text-sm shadow-md ${containerClass}`}
      style={{
        left: `${Math.min(0.9, Math.max(0, note.x)) * 100}%`,
        top: `${Math.min(0.9, Math.max(0, note.y)) * 100}%`,
        width: minimized ? "auto" : note.w,
        height: minimized ? "auto" : vaultOpen ? Math.max(note.h, 360) : note.h,
      }}
      onPointerDown={stop}
      onPointerMove={stop}
      onPointerUp={stop}
      onClick={stop}
      onContextMenu={(e) => e.preventDefault()}
      role="article"
      aria-label={sharedStyle ? "Shared note" : "Private note"}
    >
      {/* Label */}
      <div className="flex items-center gap-1 bg-black/5 px-1.5 py-0.5 text-[11px] text-gray-600">
        {sharedStyle ? (
          <span className="font-semibold text-blue-700">Shared</span>
        ) : (
          <span className="flex items-center gap-1">
            <EyeSlashIcon />
            Only you can see this
          </span>
        )}
      </div>

      {/* Title bar (drag handle) */}
      <div
        ref={titleBarRef}
        className={`flex items-center gap-1.5 border-b border-gray-200 px-2 py-1 font-semibold select-none ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
        onPointerDown={handleTitlePointerDown}
        onPointerMove={handleTitlePointerMove}
        onPointerUp={handleTitlePointerUp}
        onPointerCancel={handleTitlePointerUp}
      >
        <span
          className={`shrink-0 leading-none ${VERDICT_ICON_CLASS[note.result.verdict]}`}
          aria-hidden="true"
        >
          {VERDICT_ICON[note.result.verdict]}
        </span>
        <span className="truncate">{note.result.title}</span>
        <span className="flex-1" />
        <button
          type="button"
          title={minimized ? "Expand note" : "Minimise note"}
          aria-label={minimized ? "Expand note" : "Minimise note"}
          className="shrink-0 rounded px-1 leading-none hover:bg-black/10"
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
            className="shrink-0 rounded px-1 leading-none text-red-600 hover:bg-red-50"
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

      {/* Body */}
      {!minimized && (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-1.5">
          {isTutor && note.result.transcription && (
            <div className="mb-2">
              <p className="text-[11px] text-gray-500">
                What the AI read. AI can misread handwriting. Check this first.
              </p>
              <pre className="mt-0.5 whitespace-pre-wrap border bg-gray-50 p-1.5 text-xs">
                {note.result.transcription}
              </pre>
            </div>
          )}
          <p className="whitespace-pre-wrap text-sm">{note.result.explanation}</p>
          {isTutor && note.result.mistake_type && (
            <span className="mt-2 inline-block w-fit border border-gray-400 bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-700">
              {note.result.mistake_type}
            </span>
          )}
        </div>
      )}

      {/* Tutor actions */}
      {!minimized && isTutor && (
        <div className="flex flex-wrap gap-1.5 border-t border-gray-200 px-2 py-1.5">
          <button
            type="button"
            disabled={shared || sharing}
            className="border border-blue-600 bg-blue-600 px-2 py-0.5 text-xs text-white disabled:cursor-default disabled:border-gray-300 disabled:bg-gray-100 disabled:text-gray-500"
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
            className="border border-gray-400 bg-white px-2 py-0.5 text-xs text-gray-700"
            onPointerDown={stop}
            onPointerUp={stop}
            onClick={(e) => {
              stop(e);
              onDismiss(note);
            }}
          >
            Dismiss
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
            className="border border-gray-400 bg-white px-2 py-0.5 text-xs text-gray-700 disabled:cursor-default disabled:border-gray-300 disabled:bg-gray-100 disabled:text-gray-500"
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
              ? "Saved to Vault"
              : vaultOpen
                ? "Saving..."
                : "Save to Vault"}
          </button>
        </div>
      )}

      {/* Inline Save-to-Vault bar (tutor only). Renders above the tutor
          actions row and scrolls with the note body so all fields stay
          reachable on small screens. */}
      {!minimized && isTutor && vaultOpen && (
        <div className="flex max-h-[60%] shrink-0 flex-col gap-1.5 overflow-y-auto border-t border-gray-300 bg-gray-50 px-2 py-1.5 text-xs">
          {/* Student selector */}
          {students.length === 0 ? (
            <p className="text-gray-600">
              No student has joined this room yet.
            </p>
          ) : students.length === 1 ? (
            <p className="text-gray-600">
              Saving for: <span className="font-semibold">{students[0].name}</span>
            </p>
          ) : (
            <label className="flex items-center gap-1">
              <span className="shrink-0 text-gray-600">Saving for:</span>
              <select
                className="min-w-0 flex-1 border border-gray-400 bg-white px-1 py-0.5"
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
          <label className="flex flex-col gap-0.5">
            <span className="text-gray-600">Note (editable):</span>
            <textarea
              className="min-h-16 w-full resize-y border border-gray-400 bg-white px-1 py-0.5"
              value={vaultNoteText}
              onChange={(e) => setVaultNoteText(e.target.value)}
            />
          </label>

          {/* Chapter selector */}
          <label className="flex items-center gap-1">
            <span className="shrink-0 text-gray-600">Chapter:</span>
            <select
              className="min-w-0 flex-1 border border-gray-400 bg-white px-1 py-0.5"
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
                className="w-fit border border-blue-600 bg-white px-1.5 py-0.5 text-blue-700"
                onClick={() => setVaultChapter(note.result.chapter_guess!)}
                onPointerDown={stop}
                onPointerUp={stop}
              >
                Use AI guess: {note.result.chapter_guess}
              </button>
            )}

          {saveToVaultError && (
            <p className="border border-red-500 bg-red-50 px-1.5 py-0.5 text-red-700">
              {saveToVaultError}
            </p>
          )}

          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={students.length === 0 || !vaultStudentId || savingToVault}
              className="border border-blue-600 bg-blue-600 px-2 py-0.5 text-white disabled:cursor-default disabled:border-gray-300 disabled:bg-gray-100 disabled:text-gray-500"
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
              className="border border-gray-400 bg-white px-2 py-0.5 text-gray-700 disabled:opacity-50"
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
              "linear-gradient(135deg, transparent 0 50%, rgba(107,114,128,0.7) 50% 100%)",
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
