// Shared note types (Step 5).
//
// PRIVACY RULE — a SharedNote contains ONLY the fields the tutor explicitly
// shared: { id, rect, verdict, title, explanation, x, y }. transcription,
// cropDataUrl, mistake_type and chapter_guess are TUTOR-ONLY and must never
// be broadcast on room:{id} or written to the shared_notes table.

import { LEGACY_BOARD_H, LEGACY_BOARD_W } from "@/lib/board-types";
import type { WorldRect } from "@/lib/board-types";
import type { ReviewResult, ReviewVerdict } from "@/lib/ai"; // type-only (server module)

/**
 * The ONLY note data that ever leaves the tutor's client: broadcast on
 * room:{id} as `shared_note` and persisted in shared_notes.data.
 */
export interface SharedNote {
  /** Version 2 uses world coordinates (CSS px at zoom 1). Legacy notes without v are normalised [0..1]. */
  v?: 2;
  id: string;
  /** World rect of the flagged board region (for the ring). */
  rect: WorldRect;
  verdict: ReviewVerdict;
  title: string;
  explanation: string;
  /** World anchor position of the floating note. */
  x: number;
  y: number;
}

/** Convert a legacy v1 SharedNote (normalised [0..1]) into v2 world coordinates. */
export function normalizeSharedNote(note: SharedNote): SharedNote {
  if (note.v === 2) return note;
  return {
    ...note,
    v: 2,
    rect: {
      x: note.rect.x * LEGACY_BOARD_W,
      y: note.rect.y * LEGACY_BOARD_H,
      w: note.rect.w * LEGACY_BOARD_W,
      h: note.rect.h * LEGACY_BOARD_H,
    },
    x: note.x * LEGACY_BOARD_W,
    y: note.y * LEGACY_BOARD_H,
  };
}

/**
 * Tutor-side client state for a review note. NEVER broadcast or persisted
 * (except the explicitly-shared subset above).
 */
export interface NoteItem {
  id: string;
  rect: WorldRect;
  /** Cropped PNG of the flagged region (tutor-only, used by Step 6 Vault). */
  cropDataUrl?: string;
  result: ReviewResult;
  /** World anchor position (x, y) and constant screen CSS px size (w, h). */
  x: number;
  y: number;
  w: number;
  h: number;
  minimized: boolean;
  shared: boolean;
  /** Tutor-only: this note's crop + note were already saved to the Vault. */
  savedToVault?: boolean;
}

/** Joined student shown in the tutor's Save-to-Vault student selector. */
export interface RoomStudent {
  studentId: string;
  name: string;
}

const VALID_SHARED_VERDICTS = new Set<ReviewVerdict>([
  "correct",
  "possible_mistake",
  "not_sure",
]);

function isWorldRect(value: unknown): value is WorldRect {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.x === "number" &&
    typeof r.y === "number" &&
    typeof r.w === "number" &&
    typeof r.h === "number"
  );
}

/** Runtime guard for SharedNote (Realtime payloads + shared_notes.data rows). */
export function isSharedNote(value: unknown): value is SharedNote {
  if (!value || typeof value !== "object") return false;
  const n = value as Record<string, unknown>;
  return (
    typeof n.id === "string" &&
    isWorldRect(n.rect) &&
    typeof n.verdict === "string" &&
    VALID_SHARED_VERDICTS.has(n.verdict as ReviewVerdict) &&
    typeof n.title === "string" &&
    typeof n.explanation === "string" &&
    typeof n.x === "number" &&
    typeof n.y === "number"
  );
}
