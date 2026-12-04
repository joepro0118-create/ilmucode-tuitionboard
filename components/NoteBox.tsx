"use client";

// Floating note box rendered inside Board's `relative` overlay (Step 5).
//
// PRIVACY RULE — transcription (and mistake_type) render ONLY for the tutor
// (isTutor === true). Students only ever see the SharedNote subset:
// verdict, title, explanation.
//
// All pointer events stopPropagation() so dragging/ clicking a note never
// draws on the canvas underneath.

import { useRef, useState } from "react";
import type { ReviewVerdict } from "@/lib/ai"; // type-only (server module)
import type { NoteItem } from "@/lib/note-types";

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
  onLocalChange: (id: string, patch: Partial<Pick<NoteItem, "x" | "y" | "w" | "h" | "minimized">>) => void;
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
        height: minimized ? "auto" : note.h,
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
            className="border border-gray-400 bg-white px-2 py-0.5 text-xs text-gray-700"
            onPointerDown={stop}
            onPointerUp={stop}
            onClick={(e) => {
              stop(e);
              onSaveToVault?.(note);
            }}
          >
            Save to Vault
          </button>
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
