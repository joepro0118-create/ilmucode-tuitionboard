// Shared note types (Step 5).
//
// PRIVACY RULE — a SharedNote contains ONLY the fields the tutor explicitly
// shared: { id, rect, verdict, title, explanation, x, y }. transcription,
// cropDataUrl, mistake_type and chapter_guess are TUTOR-ONLY and must never
// be broadcast on room:{id} or written to the shared_notes table.

import type { NormalizedRect } from "@/lib/board-types";
import type { ReviewResult, ReviewVerdict } from "@/lib/ai"; // type-only (server module)

/**
 * The ONLY note data that ever leaves the tutor's client: broadcast on
 * room:{id} as `shared_note` and persisted in shared_notes.data.
 */
export interface SharedNote {
  id: string;
  /** Normalised rect of the flagged board region (for the ring). */
  rect: NormalizedRect;
  verdict: ReviewVerdict;
  title: string;
  explanation: string;
  /** Normalised position of the floating note inside the board overlay. */
  x: number;
  y: number;
}

/**
 * Tutor-side client state for a review note. NEVER broadcast or persisted
 * (except the explicitly-shared subset above).
 */
export interface NoteItem {
  id: string;
  rect: NormalizedRect;
  /** Cropped PNG of the flagged region (tutor-only, used by Step 6 Vault). */
  cropDataUrl?: string;
  result: ReviewResult;
  /** Normalised overlay position / pixel-ish size. */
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

function isNormalizedRect(value: unknown): value is NormalizedRect {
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
    isNormalizedRect(n.rect) &&
    typeof n.verdict === "string" &&
    VALID_SHARED_VERDICTS.has(n.verdict as ReviewVerdict) &&
    typeof n.title === "string" &&
    typeof n.explanation === "string" &&
    typeof n.x === "number" &&
    typeof n.y === "number"
  );
}
