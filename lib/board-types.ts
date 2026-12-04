// Shared whiteboard types and helpers.
// All coordinates and sizes are normalised to [0..1] relative to the canvas
// width/height, so a phone and a laptop show the identical board.

export type Point = [number, number];

export interface NormalizedRect {
  x: number; // [0..1]
  y: number; // [0..1]
  w: number; // [0..1], >= 0
  h: number; // [0..1], >= 0
}

export interface Stroke {
  id: string;
  authorId: string;
  tool: "pen" | "eraser";
  color: string;
  width: number; // normalised pen width (relative to canvas width)
  points: Point[];
}

export type BoardOp =
  | { type: "stroke"; stroke: Stroke }
  | { type: "undo"; strokeId: string };

export const PEN_COLORS: string[] = ["#111827", "#dc2626", "#2563eb"];
export const PEN_WIDTHS = { thin: 0.003, thick: 0.007 };
export const ERASER_WIDTH = 0.025;

/**
 * Replay a board op log in order:
 * - "stroke" ops add (or replace, deduplicating by) stroke.id.
 * - "undo" ops remove the stroke with that id.
 */
export function applyOps(ops: BoardOp[]): Stroke[] {
  const strokesById = new Map<string, Stroke>();
  for (const op of ops) {
    if (op.type === "undo") {
      strokesById.delete(op.strokeId);
    } else {
      strokesById.set(op.stroke.id, op.stroke);
    }
  }
  return [...strokesById.values()];
}

/** Runtime guard for Stroke (used for Realtime payloads and DB rows). */
export function isStroke(value: unknown): value is Stroke {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.id === "string" &&
    typeof s.authorId === "string" &&
    (s.tool === "pen" || s.tool === "eraser") &&
    typeof s.color === "string" &&
    typeof s.width === "number" &&
    Array.isArray(s.points) &&
    s.points.every(
      (p) =>
        Array.isArray(p) &&
        p.length === 2 &&
        typeof p[0] === "number" &&
        typeof p[1] === "number"
    )
  );
}

/** Runtime guard for BoardOp (used for `board_strokes.data` jsonb rows). */
export function isBoardOp(value: unknown): value is BoardOp {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.type === "undo") return typeof v.strokeId === "string";
  if (v.type === "stroke") return isStroke(v.stroke);
  return false;
}
