// Shared whiteboard types and helpers.
// Phase B (v2): All coordinates, rects, and stroke widths are in world units
// (CSS px at zoom 1). Legacy ops without `v: 2` are treated as normalised
// [0..1] on a 1600×1000 board and converted on load.

export type Point = [number, number];

export interface WorldRect {
  x: number; // world CSS px at zoom 1
  y: number;
  w: number; // >= 0
  h: number; // >= 0
}

/** Alias kept for compatibility with existing imports. */
export type NormalizedRect = WorldRect;

export interface Camera {
  /** World X at the top-left corner of the viewport. */
  x: number;
  /** World Y at the top-left corner of the viewport. */
  y: number;
  /** Zoom factor (0.25 .. 4.0). */
  zoom: number;
}

export const DEFAULT_CAMERA: Camera = { x: 0, y: 0, zoom: 1 };
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;

/** Legacy v1 board dimensions used to migrate normalised [0..1] ops/notes. */
export const LEGACY_BOARD_W = 1600;
export const LEGACY_BOARD_H = 1000;

export function screenToWorld(
  sx: number,
  sy: number,
  camera: Camera
): Point {
  return [sx / camera.zoom + camera.x, sy / camera.zoom + camera.y];
}

export function worldToScreen(
  wx: number,
  wy: number,
  camera: Camera
): Point {
  return [(wx - camera.x) * camera.zoom, (wy - camera.y) * camera.zoom];
}

export interface Stroke {
  id: string;
  authorId: string;
  tool: "pen" | "eraser" | "text";
  color: string;
  /** World CSS px at zoom 1: stroke width for pen/eraser, font size for text. */
  width: number;
  points: Point[];
  /** Multi-line text content when tool === "text". */
  text?: string;
}

export type BoardOp =
  | { v?: 2; type: "stroke"; stroke: Stroke }
  | { v?: 2; type: "strokes"; strokes: Stroke[] }
  | { v?: 2; type: "undo"; strokeId: string };

export const PEN_COLORS: string[] = [
  "#111827",
  "#2563eb",
  "#dc2626",
  "#16a34a",
  "#ea580c",
  "#7c3aed",
  "#db2777",
  "#0d9488",
];
export const PEN_WIDTHS = { small: 3, medium: 6, large: 11 };
export const TEXT_SIZES = { small: 18, medium: 24, large: 32 };
export const ERASER_WIDTH = 28;

/** Convert a legacy v1 stroke (normalised [0..1]) into world units. */
export function migrateLegacyStroke(stroke: Stroke): Stroke {
  return {
    ...stroke,
    width: stroke.width * LEGACY_BOARD_W,
    points: stroke.points.map(([nx, ny]) => [
      nx * LEGACY_BOARD_W,
      ny * LEGACY_BOARD_H,
    ]),
  };
}

/** Normalize an incoming/loaded BoardOp to v2 world units. */
export function normalizeBoardOp(op: BoardOp): BoardOp {
  if (op.type === "undo") {
    return { v: 2, type: "undo", strokeId: op.strokeId };
  }
  if (op.type === "strokes") {
    return {
      v: 2,
      type: "strokes",
      strokes:
        op.v === 2 ? op.strokes : op.strokes.map((s) => migrateLegacyStroke(s)),
    };
  }
  if (op.v === 2) return op;
  return {
    v: 2,
    type: "stroke",
    stroke: migrateLegacyStroke(op.stroke),
  };
}

/**
 * Replay a board op log in order (converting any legacy v1 ops to world units):
 * - "stroke" / "strokes" ops add (or replace, deduplicating by) stroke.id.
 * - "undo" ops remove the stroke with that id.
 */
export function applyOps(ops: BoardOp[]): Stroke[] {
  const strokesById = new Map<string, Stroke>();
  for (const rawOp of ops) {
    const op = normalizeBoardOp(rawOp);
    if (op.type === "undo") {
      strokesById.delete(op.strokeId);
    } else if (op.type === "strokes") {
      for (const s of op.strokes) {
        strokesById.set(s.id, s);
      }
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
  const validTool =
    s.tool === "pen" || s.tool === "eraser" || s.tool === "text";
  if (!validTool) return false;
  if (
    s.tool === "text" &&
    (typeof s.text !== "string" || s.text.length === 0)
  ) {
    return false;
  }
  return (
    typeof s.id === "string" &&
    typeof s.authorId === "string" &&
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
  if (v.type === "strokes") {
    return (
      Array.isArray(v.strokes) &&
      v.strokes.length > 0 &&
      v.strokes.every(isStroke)
    );
  }
  if (v.type === "stroke") return isStroke(v.stroke);
  return false;
}
