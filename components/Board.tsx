"use client";

// PRIVACY RULE — AI review results and private notes must NEVER be sent on
// the room:{id} Realtime channel; they stay in the tutor's client state until
// the tutor presses Share. This component only ever broadcasts drawing data
// (stroke_progress, stroke_end, undo, clear, lock) and the EXPLICITLY shared
// note events `shared_note` / `shared_note_delete` — which carry only the
// SharedNote subset ({ v, id, rect, verdict, title, explanation, x, y }), never
// transcription, cropDataUrl, or raw /api/review results.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import CopyLinkButton from "@/components/CopyLinkButton";
import LogoutButton from "@/components/LogoutButton";
import {
  DEFAULT_CAMERA,
  ERASER_WIDTH,
  MAX_ZOOM,
  MIN_ZOOM,
  PEN_COLORS,
  PEN_WIDTHS,
  TEXT_SIZES,
  applyOps,
  isStroke,
  screenToWorld,
  worldToScreen,
} from "@/lib/board-types";
import { fetchAllBoardOps } from "@/lib/board-ops-db";
import type { BoardOp, Camera, Stroke, WorldRect } from "@/lib/board-types";
import { isSharedNote } from "@/lib/note-types";
import type { RoomStudent, SharedNote } from "@/lib/note-types";

type Tool = "pen" | "eraser" | "text" | "move" | "select";

type HistoryEntry =
  | { kind: "add"; stroke: Stroke }
  | { kind: "move"; before: Stroke[]; after: Stroke[] };

interface ActiveTextEditor {
  id: string | null;
  x: number;
  y: number;
  value: string;
  color: string;
  fontSize: number;
  originalStroke?: Stroke;
}

const TEXT_FONT_FAMILY = "Nunito, system-ui, -apple-system, sans-serif";
let textMeasureCtx: CanvasRenderingContext2D | null = null;

function measureTextBlock(
  text: string,
  fontSize: number
): { width: number; height: number; lines: string[]; lineHeight: number } {
  const lines = text.split("\n");
  const lineHeight = Math.round(fontSize * 1.35);
  if (!textMeasureCtx && typeof document !== "undefined") {
    textMeasureCtx = document.createElement("canvas").getContext("2d");
  }
  let maxW = 0;
  if (textMeasureCtx) {
    textMeasureCtx.font = `600 ${fontSize}px ${TEXT_FONT_FAMILY}`;
    for (const line of lines) {
      const w = textMeasureCtx.measureText(line).width;
      if (w > maxW) maxW = w;
    }
  } else {
    for (const line of lines) {
      const w = line.length * fontSize * 0.58;
      if (w > maxW) maxW = w;
    }
  }
  return {
    width: Math.max(fontSize, maxW),
    height: Math.max(lineHeight, lines.length * lineHeight),
    lines,
    lineHeight,
  };
}

const PROGRESS_THROTTLE_MS = 40;
const ERASER_COLOR = "#ffffff"; // white on offscreen PNG crops
const MIN_SELECTION_SCREEN_PX = 12; // ignore tiny accidental clicks
const CROP_MAX_SIDE = 1024; // longest side of exported PNG crop
const CROP_MARGIN_PX = 20; // white padding around the crop for edge characters
const STROKE_CAP_WORLD_PAD = 4; // world-space pad so thick edge caps aren't clipped

function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `s-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function getStrokeBounds(stroke: Stroke): Bounds | null {
  if (stroke.points.length === 0) return null;
  if (stroke.tool === "text") {
    if (!stroke.text) return null;
    const [x, y] = stroke.points[0];
    const fontSize = Math.max(10, stroke.width || TEXT_SIZES.small);
    const { width, height } = measureTextBlock(stroke.text, fontSize);
    const pad = 4;
    return {
      minX: x - pad,
      minY: y - pad,
      maxX: x + width + pad,
      maxY: y + height + pad,
    };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of stroke.points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const pad = stroke.width / 2 + 2;
  return {
    minX: minX - pad,
    minY: minY - pad,
    maxX: maxX + pad,
    maxY: maxY + pad,
  };
}

function boundsIntersect(a: Bounds, b: Bounds): boolean {
  return !(
    a.maxX < b.minX ||
    a.minX > b.maxX ||
    a.maxY < b.minY ||
    a.minY > b.maxY
  );
}

function drawStrokeWorld(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  isOffscreenWhite = false
) {
  if (stroke.points.length === 0) return;
  if (stroke.tool === "text") {
    if (!stroke.text) return;
    const [x, y] = stroke.points[0];
    const fontSize = Math.max(10, stroke.width || TEXT_SIZES.small);
    const { lines, lineHeight } = measureTextBlock(stroke.text, fontSize);
    ctx.save();
    ctx.fillStyle = stroke.color;
    ctx.font = `600 ${fontSize}px ${TEXT_FONT_FAMILY}`;
    ctx.textBaseline = "top";
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], x, y + i * lineHeight);
    }
    ctx.restore();
    return;
  }
  const isTransparentErase = stroke.tool === "eraser" && !isOffscreenWhite;
  ctx.save();
  if (isTransparentErase) {
    ctx.globalCompositeOperation = "destination-out";
    ctx.strokeStyle = "rgba(0,0,0,1)";
    ctx.fillStyle = "rgba(0,0,0,1)";
  } else {
    ctx.strokeStyle = stroke.tool === "eraser" ? ERASER_COLOR : stroke.color;
    ctx.fillStyle = stroke.tool === "eraser" ? ERASER_COLOR : stroke.color;
  }
  ctx.lineWidth = Math.max(0.5, stroke.width);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (stroke.points.length === 1) {
    const [x, y] = stroke.points[0];
    ctx.beginPath();
    ctx.arc(x, y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  ctx.beginPath();
  const [x0, y0] = stroke.points[0];
  ctx.moveTo(x0, y0);
  if (stroke.points.length === 2) {
    const [x1, y1] = stroke.points[1];
    ctx.lineTo(x1, y1);
  } else {
    for (let i = 1; i < stroke.points.length - 1; i++) {
      const [cx, cy] = stroke.points[i];
      const [nx, ny] = stroke.points[i + 1];
      ctx.quadraticCurveTo(cx, cy, (cx + nx) / 2, (cy + ny) / 2);
    }
    const [lx, ly] = stroke.points[stroke.points.length - 1];
    ctx.lineTo(lx, ly);
  }
  ctx.stroke();
  ctx.restore();
}

function drawSelectionWorld(
  ctx: CanvasRenderingContext2D,
  rect: WorldRect,
  zoom: number
) {
  ctx.save();
  ctx.strokeStyle = "#B5532F";
  ctx.lineWidth = 2 / zoom;
  ctx.setLineDash([6 / zoom, 4 / zoom]);
  ctx.fillStyle = "rgba(181, 83, 47, 0.08)";
  if (typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 8 / zoom);
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
  }
  ctx.restore();
}

function drawMoveBoxWorld(
  ctx: CanvasRenderingContext2D,
  rect: WorldRect,
  zoom: number,
  isMarquee: boolean
) {
  ctx.save();
  ctx.strokeStyle = isMarquee ? "#5C4E43" : "#2563EB";
  ctx.lineWidth = 1.5 / zoom;
  ctx.setLineDash(isMarquee ? [5 / zoom, 4 / zoom] : [6 / zoom, 3 / zoom]);
  ctx.fillStyle = isMarquee
    ? "rgba(92, 78, 67, 0.07)"
    : "rgba(37, 99, 235, 0.06)";
  if (typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 6 / zoom);
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
  }
  if (!isMarquee) {
    // Draw small corner handles so the user clearly sees the selection is movable.
    ctx.setLineDash([]);
    ctx.fillStyle = "#FFFDF9";
    ctx.strokeStyle = "#2563EB";
    const r = 4 / zoom;
    const corners: [number, number][] = [
      [rect.x, rect.y],
      [rect.x + rect.w, rect.y],
      [rect.x, rect.y + rect.h],
      [rect.x + rect.w, rect.y + rect.h],
    ];
    for (const [cx, cy] of corners) {
      ctx.beginPath();
      ctx.rect(cx - r, cy - r, r * 2, r * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}

function pointInRect(px: number, py: number, rect: WorldRect, pad = 0): boolean {
  return (
    px >= rect.x - pad &&
    px <= rect.x + rect.w + pad &&
    py >= rect.y - pad &&
    py <= rect.y + rect.h + pad
  );
}

function strokeNearPoint(stroke: Stroke, px: number, py: number, tol: number): boolean {
  const b = getStrokeBounds(stroke);
  if (!b) return false;
  if (px < b.minX - tol || px > b.maxX + tol || py < b.minY - tol || py > b.maxY + tol) {
    return false;
  }
  if (stroke.tool === "text") {
    return true;
  }
  const hitR = tol + stroke.width / 2;
  const hitR2 = hitR * hitR;
  for (const [sx, sy] of stroke.points) {
    const dx = sx - px;
    const dy = sy - py;
    if (dx * dx + dy * dy <= hitR2) return true;
  }
  return false;
}

function computeStrokesUnionRect(strokes: Stroke[], ids: Set<string>): WorldRect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    if (!ids.has(s.id)) continue;
    const b = getStrokeBounds(s);
    if (!b) continue;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  if (!isFinite(minX) || !isFinite(minY)) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * Render ONLY the white background + finalized strokes (no dashed selection
 * rectangle, no remote drafts) onto an offscreen canvas, cropped to the world
 * `rect` with padding, scaled so the longest side is at most 1024px.
 * Returns null when the selection has no visible non-white ink pixels.
 */
function cropSelectionToDataUrl(
  strokes: Stroke[],
  rect: WorldRect
): string | null {
  if (rect.w < 1 || rect.h < 1) return null;

  const padRect: WorldRect = {
    x: rect.x - STROKE_CAP_WORLD_PAD,
    y: rect.y - STROKE_CAP_WORLD_PAD,
    w: rect.w + STROKE_CAP_WORLD_PAD * 2,
    h: rect.h + STROKE_CAP_WORLD_PAD * 2,
  };
  const padBounds: Bounds = {
    minX: padRect.x,
    minY: padRect.y,
    maxX: padRect.x + padRect.w,
    maxY: padRect.y + padRect.h,
  };
  let hasVisibleInk = false;
  for (const s of strokes) {
    if (s.tool === "eraser") continue;
    const b = getStrokeBounds(s);
    if (b && boundsIntersect(b, padBounds)) {
      hasVisibleInk = true;
      break;
    }
  }
  if (!hasVisibleInk) return null;

  const maxInnerSide = CROP_MAX_SIDE - CROP_MARGIN_PX * 2;
  const maxWorldSide = Math.max(padRect.w, padRect.h);
  const scale = Math.min(2, maxInnerSide / maxWorldSide);
  const innerW = Math.max(1, Math.min(maxInnerSide, Math.round(padRect.w * scale)));
  const innerH = Math.max(1, Math.min(maxInnerSide, Math.round(padRect.h * scale)));
  const outW = innerW + CROP_MARGIN_PX * 2;
  const outH = innerH + CROP_MARGIN_PX * 2;

  const off = document.createElement("canvas");
  off.width = outW;
  off.height = outH;
  const ctx = off.getContext("2d");
  if (!ctx) return null;

  // Opaque white background (eraser strokes draw white here).
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, outW, outH);

  ctx.save();
  ctx.beginPath();
  ctx.rect(CROP_MARGIN_PX, CROP_MARGIN_PX, innerW, innerH);
  ctx.clip();

  const sx = innerW / padRect.w;
  const sy = innerH / padRect.h;
  ctx.setTransform(
    sx,
    0,
    0,
    sy,
    CROP_MARGIN_PX - padRect.x * sx,
    CROP_MARGIN_PX - padRect.y * sy
  );

  for (const s of strokes) {
    const b = getStrokeBounds(s);
    if (b && boundsIntersect(b, padBounds)) {
      drawStrokeWorld(ctx, s, true);
    }
  }
  ctx.restore();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  // Verify actual non-white pixels exist (catches fully erased areas or empty corners).
  const img = ctx.getImageData(CROP_MARGIN_PX, CROP_MARGIN_PX, innerW, innerH).data;
  let inkPixels = 0;
  for (let i = 0; i < img.length; i += 4) {
    if (img[i] < 250 || img[i + 1] < 250 || img[i + 2] < 250) {
      inkPixels++;
      if (inkPixels >= 12) break;
    }
  }
  if (inkPixels < 12) return null;

  return off.toDataURL("image/png");
}

export default function Board({
  roomId,
  userId,
  userName,
  isTutor,
  initialLocked,
  initialOps,
  roomSubject,
  roomForm,
  roomChapter,
  studentCount = 0,
  onlineStudentCount,
  onPresenceStudentsChange,
  statusBanners,
  onReviewSelect,
  checkingRect,
  children,
  onSharedNote,
  onSharedNoteDelete,
  onChannelReconnect,
  registerChannelActions,
}: {
  roomId: string;
  userId: string;
  userName?: string;
  isTutor: boolean;
  initialLocked: boolean;
  initialOps: BoardOp[];
  roomSubject?: string;
  roomForm?: number;
  roomChapter?: string;
  studentCount?: number;
  onlineStudentCount?: number;
  onPresenceStudentsChange?: (students: RoomStudent[]) => void;
  statusBanners?: React.ReactNode;
  onReviewSelect?: (
    rect: WorldRect | null,
    cropDataUrl?: string | null,
    viewportWorldRect?: WorldRect,
    zoom?: number
  ) => void;
  /** World rect currently being AI-checked; shows a non-blocking "Checking..." badge. */
  checkingRect?: WorldRect | null;
  /** Render prop receiving the current local camera for rings + floating NoteBoxes. */
  children?: (camera: Camera) => React.ReactNode;
  /** A shared note arrived on room:{id} (validated with isSharedNote). */
  onSharedNote?: (note: SharedNote) => void;
  /** A shared note was deleted on room:{id} (id validated as string). */
  onSharedNoteDelete?: (noteId: string) => void;
  /** Fires whenever reloadBoard() runs (Realtime reconnect or tab-visible
      restore) so the parent can also reload shared_notes. */
  onChannelReconnect?: () => void;
  /** Lets the parent broadcast shared-note events on this component's channel. */
  registerChannelActions?: (actions: {
    broadcastSharedNote: (note: SharedNote) => void;
    broadcastSharedNoteDelete: (noteId: string) => void;
  } | null) => void;
}) {
  const supabase = useMemo(() => createClient(), []);

  const bgRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Local camera (NEVER synced). Updated immediately in ref, flushed to React
  // state inside requestAnimationFrame so canvas + rings + NoteBoxes stay in lockstep.
  const cameraRef = useRef<Camera>({ ...DEFAULT_CAMERA });
  const cameraDirtyRef = useRef(false);
  const rafIdRef = useRef<number | null>(null);

  // Drawing data lives in refs (not state) so drawing never triggers re-renders.
  const strokesRef = useRef<Stroke[]>(applyOps(initialOps));
  const undoStackRef = useRef<HistoryEntry[]>(
    strokesRef.current
      .filter((s) => s.authorId === userId)
      .map((stroke) => ({ kind: "add" as const, stroke }))
  );
  const redoStackRef = useRef<HistoryEntry[]>([]);
  const remoteDraftsRef = useRef<Map<string, Stroke>>(new Map());
  const currentStrokeRef = useRef<Stroke | null>(null);
  const dragStartRef = useRef<[number, number] | null>(null);
  const dragRectRef = useRef<WorldRect | null>(null);
  const selectionRef = useRef<WorldRect | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const pendingStrokeIdsRef = useRef<Set<string>>(new Set());
  const subscribedOnceRef = useRef(false);
  const lastProgressAtRef = useRef(0);
  const persistErrorTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  // Move / Select-strokes tool tracking.
  const selectedStrokeIdsRef = useRef<Set<string>>(new Set());
  const moveBoundsRef = useRef<WorldRect | null>(null);
  const marqueeStartRef = useRef<[number, number] | null>(null);
  const marqueeRectRef = useRef<WorldRect | null>(null);
  const moveDragRef = useRef<{
    pointerId: number;
    startWorld: [number, number];
    origStrokes: Map<string, Stroke>;
    origBounds: WorldRect;
  } | null>(null);
  const lastMoveBroadcastAtRef = useRef(0);

  // Pan & touch pinch tracking.
  const spaceHeldRef = useRef(false);
  const panRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startCamX: number;
    startCamY: number;
  } | null>(null);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(
    new Map()
  );
  const pinchRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    startCam: Camera;
  } | null>(null);

  const [camera, setCamera] = useState<Camera>(DEFAULT_CAMERA);
  const [tool, setTool] = useState<Tool>("pen");
  const [penColor, setPenColor] = useState<string>(PEN_COLORS[0]);
  const [penWidth, setPenWidth] = useState<number>(PEN_WIDTHS.small);
  const [textSize, setTextSize] = useState<number>(TEXT_SIZES.small);
  const [showMoreColors, setShowMoreColors] = useState(false);
  const [textEditor, setTextEditor] = useState<ActiveTextEditor | null>(null);
  const editingTextIdRef = useRef<string | null>(null);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const [locked, setLocked] = useState<boolean>(initialLocked);
  const [selection, setSelection] = useState<WorldRect | null>(null);
  const [persistError, setPersistError] = useState<string | null>(null);
  const [spaceHeld, setSpaceHeld] = useState<boolean>(false);
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const [isMovingStrokes, setIsMovingStrokes] = useState<boolean>(false);
  const [hoveringMoveBox, setHoveringMoveBox] = useState<boolean>(false);
  const [confirmingClear, setConfirmingClear] = useState<boolean>(false);
  const [canUndo, setCanUndo] = useState<boolean>(() =>
    undoStackRef.current.length > 0 ||
    strokesRef.current.some((s) => s.authorId === userId)
  );
  const [canRedo, setCanRedo] = useState<boolean>(false);

  const syncUndoRedoState = useCallback(() => {
    setCanUndo(
      undoStackRef.current.length > 0 ||
        strokesRef.current.some((s) => s.authorId === userId)
    );
    setCanRedo(redoStackRef.current.length > 0);
  }, [userId]);

  // ---------- drawing (requestAnimationFrame) ----------

  const drawImmediate = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const wCss = canvas.clientWidth;
    const hCss = canvas.clientHeight;
    if (wCss === 0 || hCss === 0) return;

    const cam = cameraRef.current;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(wCss * dpr);
    const targetH = Math.round(hCss * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    // Move dotted background in lockstep with the camera.
    if (bgRef.current) {
      const step = 24 * cam.zoom;
      const offsetX = (((-cam.x * cam.zoom) % step) + step) % step;
      const offsetY = (((-cam.y * cam.zoom) % step) + step) % step;
      const dotR = Math.max(0.75, Math.min(2.2, 1.25 * cam.zoom));
      bgRef.current.style.backgroundImage = `radial-gradient(#DFD3C3 ${dotR}px, transparent ${dotR}px)`;
      bgRef.current.style.backgroundSize = `${step}px ${step}px`;
      bgRef.current.style.backgroundPosition = `${offsetX}px ${offsetY}px`;
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Camera transform: world -> device pixels.
    ctx.setTransform(
      dpr * cam.zoom,
      0,
      0,
      dpr * cam.zoom,
      -cam.x * cam.zoom * dpr,
      -cam.y * cam.zoom * dpr
    );

    // Viewport culling bounds in world coordinates.
    const viewBounds: Bounds = {
      minX: cam.x,
      minY: cam.y,
      maxX: cam.x + wCss / cam.zoom,
      maxY: cam.y + hCss / cam.zoom,
    };

    for (const s of strokesRef.current) {
      if (editingTextIdRef.current && s.id === editingTextIdRef.current) {
        continue;
      }
      const b = getStrokeBounds(s);
      if (b && boundsIntersect(b, viewBounds)) {
        drawStrokeWorld(ctx, s);
      }
    }
    for (const s of remoteDraftsRef.current.values()) {
      const b = getStrokeBounds(s);
      if (b && boundsIntersect(b, viewBounds)) {
        drawStrokeWorld(ctx, s);
      }
    }
    const current = currentStrokeRef.current;
    if (current) {
      drawStrokeWorld(ctx, current);
    }
    const rect = dragRectRef.current ?? selectionRef.current;
    if (rect) {
      drawSelectionWorld(ctx, rect, cam.zoom);
    }
    if (marqueeRectRef.current) {
      drawMoveBoxWorld(ctx, marqueeRectRef.current, cam.zoom, true);
    } else if (moveBoundsRef.current) {
      drawMoveBoxWorld(ctx, moveBoundsRef.current, cam.zoom, false);
    }
  }, []);

  const scheduleDraw = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = window.requestAnimationFrame(() => {
      rafIdRef.current = null;
      drawImmediate();
      if (cameraDirtyRef.current) {
        cameraDirtyRef.current = false;
        setCamera({ ...cameraRef.current });
      }
    });
  }, [drawImmediate]);

  const updateCamera = useCallback(
    (next: Camera) => {
      cameraRef.current = {
        x: next.x,
        y: next.y,
        zoom: clampZoom(next.zoom),
      };
      cameraDirtyRef.current = true;
      scheduleDraw();
    },
    [scheduleDraw]
  );

  // Initial draw + resize handling + RAF cleanup.
  useEffect(() => {
    scheduleDraw();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => scheduleDraw());
    ro.observe(canvas);
    return () => {
      ro.disconnect();
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [scheduleDraw]);

  // ---------- wheel pan & Ctrl/Cmd+wheel zoom ----------

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    function onWheel(e: WheelEvent) {
      e.preventDefault();
      const cam = cameraRef.current;
      if (e.ctrlKey || e.metaKey) {
        const rect = canvas!.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const factor = Math.exp(-e.deltaY * 0.0025);
        const nextZoom = clampZoom(cam.zoom * factor);
        const [wx, wy] = screenToWorld(sx, sy, cam);
        updateCamera({
          x: wx - sx / nextZoom,
          y: wy - sy / nextZoom,
          zoom: nextZoom,
        });
      } else {
        updateCamera({
          x: cam.x + e.deltaX / cam.zoom,
          y: cam.y + e.deltaY / cam.zoom,
          zoom: cam.zoom,
        });
      }
    }

    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [updateCamera]);

  // ---------- persistence ----------

  const showPersistError = useCallback(() => {
    setPersistError(
      "Couldn't save the board. The latest change may be missing after a refresh."
    );
    if (persistErrorTimeoutRef.current) {
      clearTimeout(persistErrorTimeoutRef.current);
    }
    persistErrorTimeoutRef.current = setTimeout(() => {
      setPersistError(null);
    }, 8000);
  }, []);

  useEffect(() => {
    return () => {
      if (persistErrorTimeoutRef.current) {
        clearTimeout(persistErrorTimeoutRef.current);
      }
    };
  }, []);

  // Insert a finished op into board_strokes (retry ONCE, then a non-blocking
  // banner — never fail silently).
  const persistOp = useCallback(
    async (op: BoardOp) => {
      const trackedIds =
        op.type === "stroke"
          ? [op.stroke.id]
          : op.type === "strokes"
            ? op.strokes.map((s) => s.id)
            : [];
      for (const id of trackedIds) {
        pendingStrokeIdsRef.current.add(id);
      }
      try {
        for (let attempt = 1; attempt <= 2; attempt++) {
          const { error } = await supabase
            .from("board_strokes")
            .insert({ room_id: roomId, data: op });
          if (!error) return true;
          console.error(
            `Board: failed to persist op "${op.type}" (attempt ${attempt}/2)`,
            error
          );
        }
        showPersistError();
        return false;
      } finally {
        for (const id of trackedIds) {
          pendingStrokeIdsRef.current.delete(id);
        }
      }
    },
    [roomId, supabase, showPersistError]
  );

  // ---------- reload (late join / refresh / reconnect / tab visible) ----------

  const onChannelReconnectRef = useRef(onChannelReconnect);
  useEffect(() => {
    onChannelReconnectRef.current = onChannelReconnect;
  }, [onChannelReconnect]);

  const reloadBoard = useCallback(async () => {
    // Notify the parent so it also reloads shared_notes on reconnect.
    onChannelReconnectRef.current?.();
    const { ops, error } = await fetchAllBoardOps(supabase, roomId);
    if (error) {
      console.error("Board: failed to reload strokes", error);
      return;
    }
    const reloaded = applyOps(ops);
    // Race guard: preserve any genuinely in-flight local strokes (new, redone, or moved)
    // that haven't finished persisting yet (so a tutor Clear while away clears).
    const reloadedById = new Map(reloaded.map((s) => [s.id, s]));
    for (const s of strokesRef.current) {
      if (pendingStrokeIdsRef.current.has(s.id)) {
        reloadedById.set(s.id, s);
      }
    }
    strokesRef.current = [...reloadedById.values()];
    if (selectedStrokeIdsRef.current.size > 0) {
      moveBoundsRef.current = computeStrokesUnionRect(
        strokesRef.current,
        selectedStrokeIdsRef.current
      );
    }
    syncUndoRedoState();
    scheduleDraw();
    const { data: room, error: roomError } = await supabase
      .from("rooms")
      .select("locked")
      .eq("id", roomId)
      .maybeSingle();
    if (roomError) {
      console.error("Board: failed to reload room lock state", roomError);
      return;
    }
    if (room) setLocked(room.locked);
  }, [roomId, supabase, scheduleDraw, syncUndoRedoState]);

  // ---------- realtime channel ----------

  const onSharedNoteRef = useRef(onSharedNote);
  const onSharedNoteDeleteRef = useRef(onSharedNoteDelete);
  const onPresenceStudentsRef = useRef(onPresenceStudentsChange);
  useEffect(() => {
    onSharedNoteRef.current = onSharedNote;
    onSharedNoteDeleteRef.current = onSharedNoteDelete;
    onPresenceStudentsRef.current = onPresenceStudentsChange;
  }, [onSharedNote, onSharedNoteDelete, onPresenceStudentsChange]);

  useEffect(() => {
    const channel = supabase.channel(`room:${roomId}`, {
      config: {
        broadcast: { self: false },
        presence: { key: userId },
      },
    });
    channelRef.current = channel;

    channel
      .on("presence", { event: "sync" }, () => {
        const state = channel.presenceState();
        const seen = new Map<string, RoomStudent>();
        for (const entries of Object.values(state)) {
          if (!Array.isArray(entries)) continue;
          for (const raw of entries) {
            if (!raw || typeof raw !== "object") continue;
            const entry = raw as Record<string, unknown>;
            if (entry.role !== "student" || typeof entry.userId !== "string") {
              continue;
            }
            if (!seen.has(entry.userId)) {
              const displayName =
                typeof entry.name === "string" && entry.name.trim().length > 0
                  ? entry.name.trim()
                  : "Student";
              seen.set(entry.userId, {
                studentId: entry.userId,
                name: displayName,
              });
            }
          }
        }
        onPresenceStudentsRef.current?.([...seen.values()]);
      })
      .on("broadcast", { event: "stroke_progress" }, (msg) => {
        const stroke = msg.payload?.stroke;
        if (!isStroke(stroke)) return;
        remoteDraftsRef.current.set(stroke.id, stroke);
        scheduleDraw();
      })
      .on("broadcast", { event: "stroke_end" }, (msg) => {
        const stroke = msg.payload?.stroke;
        if (!isStroke(stroke)) return;
        remoteDraftsRef.current.delete(stroke.id);
        const idx = strokesRef.current.findIndex((s) => s.id === stroke.id);
        if (idx >= 0) {
          const next = [...strokesRef.current];
          next[idx] = stroke;
          strokesRef.current = next;
        } else {
          strokesRef.current = [...strokesRef.current, stroke];
        }
        scheduleDraw();
      })
      .on("broadcast", { event: "strokes_move" }, (msg) => {
        const moved = msg.payload?.strokes;
        if (!Array.isArray(moved)) return;
        const valid = moved.filter(isStroke);
        if (valid.length === 0) return;
        const byId = new Map(valid.map((s) => [s.id, s]));
        strokesRef.current = strokesRef.current.map((s) => byId.get(s.id) ?? s);
        if (selectedStrokeIdsRef.current.size > 0) {
          moveBoundsRef.current = computeStrokesUnionRect(
            strokesRef.current,
            selectedStrokeIdsRef.current
          );
        }
        scheduleDraw();
      })
      .on("broadcast", { event: "undo" }, (msg) => {
        const strokeId = msg.payload?.strokeId;
        if (typeof strokeId !== "string") return;
        strokesRef.current = strokesRef.current.filter(
          (s) => s.id !== strokeId
        );
        scheduleDraw();
      })
      .on("broadcast", { event: "clear" }, () => {
        strokesRef.current = [];
        undoStackRef.current = [];
        redoStackRef.current = [];
        remoteDraftsRef.current.clear();
        syncUndoRedoState();
        scheduleDraw();
      })
      .on("broadcast", { event: "lock" }, (msg) => {
        if (typeof msg.payload?.locked === "boolean") {
          setLocked(msg.payload.locked);
        }
      })
      .on("broadcast", { event: "shared_note" }, (msg) => {
        // PRIVACY RULE: the payload must be a valid SharedNote (no
        // transcription / cropDataUrl / mistake_type / chapter_guess).
        const note = msg.payload?.note;
        if (!isSharedNote(note)) return;
        onSharedNoteRef.current?.(note);
      })
      .on("broadcast", { event: "shared_note_delete" }, (msg) => {
        const noteId = msg.payload?.noteId;
        if (typeof noteId !== "string") return;
        onSharedNoteDeleteRef.current?.(noteId);
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          void channel.track({
            userId,
            name: userName || (isTutor ? "Tutor" : "Student"),
            role: isTutor ? "tutor" : "student",
          });
          if (subscribedOnceRef.current) {
            void reloadBoard();
          } else {
            subscribedOnceRef.current = true;
          }
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.error("Board: realtime channel error", status);
        }
      });

    registerChannelActions?.({
      broadcastSharedNote: (note: SharedNote) => {
        channelRef.current?.send({
          type: "broadcast",
          event: "shared_note",
          payload: { note },
        });
      },
      broadcastSharedNoteDelete: (noteId: string) => {
        channelRef.current?.send({
          type: "broadcast",
          event: "shared_note_delete",
          payload: { noteId },
        });
      },
    });

    return () => {
      registerChannelActions?.(null);
      void channel.unsubscribe();
      channelRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, supabase, scheduleDraw, reloadBoard, syncUndoRedoState]);

  // Resync when the tab becomes visible again.
  useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        void reloadBoard();
      }
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [reloadBoard]);

  // ---------- pointer helpers ----------

  function getScreenPos(e: React.PointerEvent<HTMLCanvasElement>): [number, number] {
    const canvas = canvasRef.current;
    if (!canvas) return [0, 0];
    const rect = canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  function maybeBroadcastProgress(stroke: Stroke) {
    const now = performance.now();
    if (now - lastProgressAtRef.current < PROGRESS_THROTTLE_MS) return;
    lastProgressAtRef.current = now;
    channelRef.current?.send({
      type: "broadcast",
      event: "stroke_progress",
      payload: { stroke },
    });
  }

  function dismissSelection() {
    if (!selectionRef.current) return;
    selectionRef.current = null;
    setSelection(null);
    onReviewSelect?.(null);
    scheduleDraw();
  }

  function finishSelectionDrag() {
    const rect = dragRectRef.current;
    dragStartRef.current = null;
    dragRectRef.current = null;
    const cam = cameraRef.current;
    const minWorld = MIN_SELECTION_SCREEN_PX / cam.zoom;
    if (rect && Math.max(rect.w, rect.h) >= minWorld) {
      selectionRef.current = rect;
      setSelection(rect);
      const cropDataUrl = cropSelectionToDataUrl(strokesRef.current, rect);
      const canvas = canvasRef.current;
      const wCss = canvas?.clientWidth ?? window.innerWidth;
      const hCss = canvas?.clientHeight ?? window.innerHeight;
      const viewportWorldRect: WorldRect = {
        x: cam.x,
        y: cam.y,
        w: wCss / cam.zoom,
        h: hCss / cam.zoom,
      };
      onReviewSelect?.(rect, cropDataUrl, viewportWorldRect, cam.zoom);
    }
    scheduleDraw();
  }

  function finishStroke(stroke: Stroke) {
    currentStrokeRef.current = null;
    if (strokesRef.current.some((s) => s.id === stroke.id)) return;
    strokesRef.current = [...strokesRef.current, stroke];
    undoStackRef.current.push({ kind: "add", stroke });
    redoStackRef.current = [];
    syncUndoRedoState();
    scheduleDraw();
    channelRef.current?.send({
      type: "broadcast",
      event: "stroke_end",
      payload: { stroke },
    });
    void persistOp({ v: 2, type: "stroke", stroke });
  }

  const clearMoveSelection = useCallback(() => {
    selectedStrokeIdsRef.current = new Set();
    moveBoundsRef.current = null;
    marqueeStartRef.current = null;
    marqueeRectRef.current = null;
    moveDragRef.current = null;
    setIsMovingStrokes(false);
    setHoveringMoveBox(false);
    scheduleDraw();
  }, [scheduleDraw]);

  const cancelTextEditor = useCallback(() => {
    editingTextIdRef.current = null;
    setTextEditor(null);
    scheduleDraw();
  }, [scheduleDraw]);

  const commitTextEditor = useCallback(
    (editor: ActiveTextEditor | null) => {
      if (!editor) return;
      editingTextIdRef.current = null;
      setTextEditor(null);
      const trimmed = editor.value.replace(/\s+$/, "");
      if (!trimmed.trim()) {
        if (editor.originalStroke) {
          const targetId = editor.originalStroke.id;
          strokesRef.current = strokesRef.current.filter(
            (s) => s.id !== targetId
          );
          undoStackRef.current.push({
            kind: "add",
            stroke: editor.originalStroke,
          });
          redoStackRef.current = [];
          syncUndoRedoState();
          scheduleDraw();
          channelRef.current?.send({
            type: "broadcast",
            event: "undo",
            payload: { strokeId: targetId },
          });
          void persistOp({ v: 2, type: "undo", strokeId: targetId });
        } else {
          scheduleDraw();
        }
        return;
      }

      const stroke: Stroke = {
        id: editor.id ?? newId(),
        authorId: editor.originalStroke?.authorId ?? userId,
        tool: "text",
        color: editor.color,
        width: editor.fontSize,
        points: [[editor.x, editor.y]],
        text: trimmed,
      };

      if (editor.originalStroke) {
        strokesRef.current = strokesRef.current.map((s) =>
          s.id === stroke.id ? stroke : s
        );
        undoStackRef.current.push({
          kind: "move",
          before: [editor.originalStroke],
          after: [stroke],
        });
        redoStackRef.current = [];
        syncUndoRedoState();
        scheduleDraw();
        channelRef.current?.send({
          type: "broadcast",
          event: "stroke_end",
          payload: { stroke },
        });
        void persistOp({ v: 2, type: "stroke", stroke });
      } else {
        finishStroke(stroke);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [userId, syncUndoRedoState, scheduleDraw, persistOp]
  );

  const textEditorKey = textEditor
    ? `${textEditor.id ?? "new"}:${textEditor.x}:${textEditor.y}`
    : null;

  useEffect(() => {
    if (!textEditorKey) return;
    const id = window.requestAnimationFrame(() => {
      const el = textAreaRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    });
    return () => window.cancelAnimationFrame(id);
  }, [textEditorKey]);

  function selectTool(next: Tool) {
    if (textEditor) {
      commitTextEditor(textEditor);
    }
    if (next !== "move") {
      clearMoveSelection();
    }
    setTool(next);
  }

  function maybeBroadcastMove(strokes: Stroke[]) {
    const now = performance.now();
    if (now - lastMoveBroadcastAtRef.current < PROGRESS_THROTTLE_MS) return;
    lastMoveBroadcastAtRef.current = now;
    channelRef.current?.send({
      type: "broadcast",
      event: "strokes_move",
      payload: { strokes },
    });
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const [sx, sy] = getScreenPos(e);
    activePointersRef.current.set(e.pointerId, { x: sx, y: sy });

    // Two-finger touch: always pan & pinch-zoom (abort any in-progress stroke/selection).
    if (activePointersRef.current.size === 2) {
      currentStrokeRef.current = null;
      dragStartRef.current = null;
      dragRectRef.current = null;
      marqueeStartRef.current = null;
      marqueeRectRef.current = null;
      moveDragRef.current = null;
      setIsMovingStrokes(false);
      panRef.current = null;
      setIsPanning(false);
      const pts = [...activePointersRef.current.values()];
      const dx = pts[1].x - pts[0].x;
      const dy = pts[1].y - pts[0].y;
      pinchRef.current = {
        dist: Math.hypot(dx, dy),
        midX: (pts[0].x + pts[1].x) / 2,
        midY: (pts[0].y + pts[1].y) / 2,
        startCam: { ...cameraRef.current },
      };
      scheduleDraw();
      return;
    }
    if (activePointersRef.current.size > 2) return;

    // Middle-mouse drag or Space+drag: pan camera.
    const shouldPan =
      e.button === 1 || (e.button === 0 && spaceHeldRef.current);
    if (shouldPan) {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      const cam = cameraRef.current;
      panRef.current = {
        pointerId: e.pointerId,
        startX: sx,
        startY: sy,
        startCamX: cam.x,
        startCamY: cam.y,
      };
      setIsPanning(true);
      return;
    }

    if (e.button !== 0) return;

    // If a text editor is open, clicking the canvas commits it first.
    if (textEditor) {
      commitTextEditor(textEditor);
      return;
    }

    const worldPos = screenToWorld(sx, sy, cameraRef.current);

    if (isTutor && tool === "select") {
      canvas.setPointerCapture(e.pointerId);
      if (selectionRef.current) {
        selectionRef.current = null;
        setSelection(null);
        onReviewSelect?.(null);
      }
      dragStartRef.current = worldPos;
      dragRectRef.current = { x: worldPos[0], y: worldPos[1], w: 0, h: 0 };
      scheduleDraw();
      return;
    }

    // Locked board: only the tutor can draw, type, or move strokes.
    if (locked && !isTutor) return;

    if (tool === "text") {
      const tol = 8 / cameraRef.current.zoom;
      for (let i = strokesRef.current.length - 1; i >= 0; i--) {
        const s = strokesRef.current[i];
        if (s.tool !== "text" || !s.text) continue;
        if (strokeNearPoint(s, worldPos[0], worldPos[1], tol)) {
          editingTextIdRef.current = s.id;
          setTextEditor({
            id: s.id,
            x: s.points[0][0],
            y: s.points[0][1],
            value: s.text,
            color: s.color,
            fontSize: s.width || TEXT_SIZES.small,
            originalStroke: { ...s, points: s.points.map(([px, py]) => [px, py]) },
          });
          scheduleDraw();
          return;
        }
      }
      editingTextIdRef.current = null;
      setTextEditor({
        id: null,
        x: worldPos[0],
        y: worldPos[1],
        value: "",
        color: penColor,
        fontSize: textSize,
      });
      return;
    }

    if (tool === "move") {
      canvas.setPointerCapture(e.pointerId);
      const pad = 8 / cameraRef.current.zoom;
      if (
        moveBoundsRef.current &&
        selectedStrokeIdsRef.current.size > 0 &&
        pointInRect(worldPos[0], worldPos[1], moveBoundsRef.current, pad)
      ) {
        // Start dragging the selected strokes.
        const origStrokes = new Map<string, Stroke>();
        for (const s of strokesRef.current) {
          if (selectedStrokeIdsRef.current.has(s.id)) {
            origStrokes.set(s.id, {
              ...s,
              points: s.points.map(([px, py]) => [px, py]),
            });
          }
        }
        moveDragRef.current = {
          pointerId: e.pointerId,
          startWorld: worldPos,
          origStrokes,
          origBounds: { ...moveBoundsRef.current },
        };
        setIsMovingStrokes(true);
        return;
      }

      // Otherwise start a new marquee selection box.
      selectedStrokeIdsRef.current = new Set();
      moveBoundsRef.current = null;
      marqueeStartRef.current = worldPos;
      marqueeRectRef.current = { x: worldPos[0], y: worldPos[1], w: 0, h: 0 };
      scheduleDraw();
      return;
    }

    canvas.setPointerCapture(e.pointerId);
    currentStrokeRef.current = {
      id: newId(),
      authorId: userId,
      tool: tool === "eraser" ? "eraser" : "pen",
      color: tool === "eraser" ? ERASER_COLOR : penColor,
      width: tool === "eraser" ? ERASER_WIDTH : penWidth,
      points: [worldPos],
    };
    scheduleDraw();
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const [sx, sy] = getScreenPos(e);
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: sx, y: sy });
    }

    // Two-finger pan & pinch-zoom.
    if (pinchRef.current && activePointersRef.current.size === 2) {
      const pts = [...activePointersRef.current.values()];
      const dx = pts[1].x - pts[0].x;
      const dy = pts[1].y - pts[0].y;
      const dist = Math.hypot(dx, dy);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const pinch = pinchRef.current;
      const scale = pinch.dist > 0 ? dist / pinch.dist : 1;
      const nextZoom = clampZoom(pinch.startCam.zoom * scale);
      const [wx, wy] = screenToWorld(pinch.midX, pinch.midY, pinch.startCam);
      updateCamera({
        x: wx - midX / nextZoom,
        y: wy - midY / nextZoom,
        zoom: nextZoom,
      });
      return;
    }

    // Single-pointer pan (Space / middle-mouse).
    if (panRef.current && panRef.current.pointerId === e.pointerId) {
      const pan = panRef.current;
      const cam = cameraRef.current;
      updateCamera({
        x: pan.startCamX - (sx - pan.startX) / cam.zoom,
        y: pan.startCamY - (sy - pan.startY) / cam.zoom,
        zoom: cam.zoom,
      });
      return;
    }

    const worldPos = screenToWorld(sx, sy, cameraRef.current);

    // Dragging selected strokes.
    if (moveDragRef.current && moveDragRef.current.pointerId === e.pointerId) {
      const drag = moveDragRef.current;
      const dx = worldPos[0] - drag.startWorld[0];
      const dy = worldPos[1] - drag.startWorld[1];
      const movedList: Stroke[] = [];
      strokesRef.current = strokesRef.current.map((s) => {
        const orig = drag.origStrokes.get(s.id);
        if (!orig) return s;
        const translated: Stroke = {
          ...orig,
          points: orig.points.map(([px, py]) => [px + dx, py + dy]),
        };
        movedList.push(translated);
        return translated;
      });
      moveBoundsRef.current = {
        x: drag.origBounds.x + dx,
        y: drag.origBounds.y + dy,
        w: drag.origBounds.w,
        h: drag.origBounds.h,
      };
      scheduleDraw();
      if (movedList.length > 0) {
        maybeBroadcastMove(movedList);
      }
      return;
    }

    // Dragging a marquee selection box.
    if (marqueeStartRef.current && marqueeRectRef.current) {
      const start = marqueeStartRef.current;
      marqueeRectRef.current = {
        x: Math.min(start[0], worldPos[0]),
        y: Math.min(start[1], worldPos[1]),
        w: Math.abs(worldPos[0] - start[0]),
        h: Math.abs(worldPos[1] - start[1]),
      };
      scheduleDraw();
      return;
    }

    if (dragStartRef.current && dragRectRef.current) {
      const start = dragStartRef.current;
      dragRectRef.current = {
        x: Math.min(start[0], worldPos[0]),
        y: Math.min(start[1], worldPos[1]),
        w: Math.abs(worldPos[0] - start[0]),
        h: Math.abs(worldPos[1] - start[1]),
      };
      scheduleDraw();
      return;
    }

    const stroke = currentStrokeRef.current;
    if (!stroke) {
      // Hover cursor feedback when over selected strokes in move mode.
      if (tool === "move" && moveBoundsRef.current) {
        const over = pointInRect(
          worldPos[0],
          worldPos[1],
          moveBoundsRef.current,
          8 / cameraRef.current.zoom
        );
        if (over !== hoveringMoveBox) setHoveringMoveBox(over);
      } else if (hoveringMoveBox) {
        setHoveringMoveBox(false);
      }
      return;
    }

    const canvas = canvasRef.current;
    const rect = canvas?.getBoundingClientRect();
    const rawEvents =
      typeof e.nativeEvent.getCoalescedEvents === "function"
        ? e.nativeEvent.getCoalescedEvents()
        : [];
    const samples = rawEvents.length > 0 ? rawEvents : [e.nativeEvent];
    // Drop sub-pixel jitter (~1.5 screen px) so stroke payloads stay small.
    const minWorldDelta = 1.5 / cameraRef.current.zoom;
    let added = false;
    for (const sample of samples) {
      const samplePos = rect
        ? screenToWorld(
            sample.clientX - rect.left,
            sample.clientY - rect.top,
            cameraRef.current
          )
        : worldPos;
      const last = stroke.points[stroke.points.length - 1];
      if (
        Math.abs(samplePos[0] - last[0]) < minWorldDelta &&
        Math.abs(samplePos[1] - last[1]) < minWorldDelta
      ) {
        continue;
      }
      stroke.points.push(samplePos);
      added = true;
    }
    if (!added) return;
    scheduleDraw();
    maybeBroadcastProgress(stroke);
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    activePointersRef.current.delete(e.pointerId);

    if (pinchRef.current) {
      if (activePointersRef.current.size < 2) {
        pinchRef.current = null;
      }
      return;
    }

    if (panRef.current && panRef.current.pointerId === e.pointerId) {
      panRef.current = null;
      setIsPanning(false);
      return;
    }

    if (moveDragRef.current && moveDragRef.current.pointerId === e.pointerId) {
      const drag = moveDragRef.current;
      moveDragRef.current = null;
      setIsMovingStrokes(false);
      const [sx, sy] = getScreenPos(e);
      const worldPos = screenToWorld(sx, sy, cameraRef.current);
      const movedDist = Math.hypot(
        worldPos[0] - drag.startWorld[0],
        worldPos[1] - drag.startWorld[1]
      );
      if (movedDist > 0.5) {
        const movedStrokes = strokesRef.current.filter((s) =>
          drag.origStrokes.has(s.id)
        );
        if (movedStrokes.length > 0) {
          const before = movedStrokes
            .map((ms) => drag.origStrokes.get(ms.id))
            .filter((s): s is Stroke => Boolean(s));
          if (before.length === movedStrokes.length) {
            undoStackRef.current.push({
              kind: "move",
              before,
              after: movedStrokes,
            });
            redoStackRef.current = [];
            syncUndoRedoState();
          }
          channelRef.current?.send({
            type: "broadcast",
            event: "strokes_move",
            payload: { strokes: movedStrokes },
          });
          void persistOp({ v: 2, type: "strokes", strokes: movedStrokes });
        }
      }
      scheduleDraw();
      return;
    }

    if (marqueeStartRef.current && marqueeRectRef.current) {
      const rect = marqueeRectRef.current;
      const clickPos = marqueeStartRef.current;
      marqueeStartRef.current = null;
      marqueeRectRef.current = null;

      const minDrag = 8 / cameraRef.current.zoom;
      const picked = new Set<string>();
      if (Math.max(rect.w, rect.h) < minDrag) {
        // Click select: pick topmost stroke under the cursor.
        const tol = 12 / cameraRef.current.zoom;
        for (let i = strokesRef.current.length - 1; i >= 0; i--) {
          const s = strokesRef.current[i];
          if (s.tool === "eraser") continue;
          if (strokeNearPoint(s, clickPos[0], clickPos[1], tol)) {
            picked.add(s.id);
            break;
          }
        }
      } else {
        // Marquee select: pick all pen strokes intersecting the dragged rectangle,
        // plus any intersecting eraser touch-ups when at least one pen stroke is picked.
        const mqBounds: Bounds = {
          minX: rect.x,
          minY: rect.y,
          maxX: rect.x + rect.w,
          maxY: rect.y + rect.h,
        };
        for (const s of strokesRef.current) {
          if (s.tool === "eraser") continue;
          const b = getStrokeBounds(s);
          if (b && boundsIntersect(b, mqBounds)) {
            picked.add(s.id);
          }
        }
        if (picked.size > 0) {
          for (const s of strokesRef.current) {
            if (s.tool !== "eraser") continue;
            const b = getStrokeBounds(s);
            if (b && boundsIntersect(b, mqBounds)) {
              picked.add(s.id);
            }
          }
        }
      }

      selectedStrokeIdsRef.current = picked;
      moveBoundsRef.current = computeStrokesUnionRect(
        strokesRef.current,
        picked
      );
      scheduleDraw();
      return;
    }

    if (dragStartRef.current) {
      finishSelectionDrag();
      return;
    }
    const stroke = currentStrokeRef.current;
    if (!stroke) return;
    if (stroke.points.length === 0) {
      currentStrokeRef.current = null;
      return;
    }
    finishStroke(stroke);
  }

  function handlePointerCancel(e: React.PointerEvent<HTMLCanvasElement>) {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchRef.current = null;
    }
    if (panRef.current && panRef.current.pointerId === e.pointerId) {
      panRef.current = null;
      setIsPanning(false);
    }
    if (moveDragRef.current && moveDragRef.current.pointerId === e.pointerId) {
      // Revert to original positions on cancel.
      const drag = moveDragRef.current;
      strokesRef.current = strokesRef.current.map(
        (s) => drag.origStrokes.get(s.id) ?? s
      );
      moveBoundsRef.current = drag.origBounds;
      moveDragRef.current = null;
      setIsMovingStrokes(false);
    }
    marqueeStartRef.current = null;
    marqueeRectRef.current = null;
    currentStrokeRef.current = null;
    dragStartRef.current = null;
    dragRectRef.current = null;
    scheduleDraw();
  }

  // ---------- toolbar actions ----------

  const handleUndo = useCallback(async () => {
    if (locked && !isTutor) return;
    let entry = undoStackRef.current.pop();
    if (!entry) {
      for (let i = strokesRef.current.length - 1; i >= 0; i--) {
        const stroke = strokesRef.current[i];
        if (stroke.authorId === userId) {
          entry = { kind: "add", stroke };
          break;
        }
      }
    }
    if (!entry) return;

    if (entry.kind === "add") {
      const targetId = entry.stroke.id;
      if (!strokesRef.current.some((s) => s.id === targetId)) {
        syncUndoRedoState();
        return;
      }
      strokesRef.current = strokesRef.current.filter((s) => s.id !== targetId);
      if (selectedStrokeIdsRef.current.has(targetId)) {
        selectedStrokeIdsRef.current.delete(targetId);
        moveBoundsRef.current = computeStrokesUnionRect(
          strokesRef.current,
          selectedStrokeIdsRef.current
        );
      }
      redoStackRef.current.push(entry);
      syncUndoRedoState();
      scheduleDraw();
      channelRef.current?.send({
        type: "broadcast",
        event: "undo",
        payload: { strokeId: targetId },
      });
      await persistOp({ v: 2, type: "undo", strokeId: targetId });
      return;
    }

    const beforeById = new Map(entry.before.map((s) => [s.id, s]));
    strokesRef.current = strokesRef.current.map(
      (s) => beforeById.get(s.id) ?? s
    );
    if (selectedStrokeIdsRef.current.size > 0) {
      moveBoundsRef.current = computeStrokesUnionRect(
        strokesRef.current,
        selectedStrokeIdsRef.current
      );
    }
    redoStackRef.current.push(entry);
    syncUndoRedoState();
    scheduleDraw();
    channelRef.current?.send({
      type: "broadcast",
      event: "strokes_move",
      payload: { strokes: entry.before },
    });
    await persistOp({ v: 2, type: "strokes", strokes: entry.before });
  }, [locked, isTutor, userId, syncUndoRedoState, scheduleDraw, persistOp]);

  const handleRedo = useCallback(async () => {
    if (locked && !isTutor) return;
    const entry = redoStackRef.current.pop();
    if (!entry) return;

    if (entry.kind === "add") {
      if (!strokesRef.current.some((s) => s.id === entry.stroke.id)) {
        strokesRef.current = [...strokesRef.current, entry.stroke];
      }
      undoStackRef.current.push(entry);
      syncUndoRedoState();
      scheduleDraw();
      channelRef.current?.send({
        type: "broadcast",
        event: "stroke_end",
        payload: { stroke: entry.stroke },
      });
      await persistOp({ v: 2, type: "stroke", stroke: entry.stroke });
      return;
    }

    const afterById = new Map(entry.after.map((s) => [s.id, s]));
    strokesRef.current = strokesRef.current.map(
      (s) => afterById.get(s.id) ?? s
    );
    if (selectedStrokeIdsRef.current.size > 0) {
      moveBoundsRef.current = computeStrokesUnionRect(
        strokesRef.current,
        selectedStrokeIdsRef.current
      );
    }
    undoStackRef.current.push(entry);
    syncUndoRedoState();
    scheduleDraw();
    channelRef.current?.send({
      type: "broadcast",
      event: "strokes_move",
      payload: { strokes: entry.after },
    });
    await persistOp({ v: 2, type: "strokes", strokes: entry.after });
  }, [locked, isTutor, syncUndoRedoState, scheduleDraw, persistOp]);

  const handleZoomBy = useCallback(
    (factor: number) => {
      const canvas = canvasRef.current;
      const wCss = canvas?.clientWidth ?? window.innerWidth;
      const hCss = canvas?.clientHeight ?? window.innerHeight;
      const cx = wCss / 2;
      const cy = hCss / 2;
      const cam = cameraRef.current;
      const nextZoom = clampZoom(cam.zoom * factor);
      const [wx, wy] = screenToWorld(cx, cy, cam);
      updateCamera({
        x: wx - cx / nextZoom,
        y: wy - cy / nextZoom,
        zoom: nextZoom,
      });
    },
    [updateCamera]
  );

  const handleFitToContent = useCallback(() => {
    const strokes = strokesRef.current;
    if (strokes.length === 0) {
      updateCamera({ ...DEFAULT_CAMERA });
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const s of strokes) {
      const b = getStrokeBounds(s);
      if (!b) continue;
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    if (!isFinite(minX) || !isFinite(minY)) {
      updateCamera({ ...DEFAULT_CAMERA });
      return;
    }

    const canvas = canvasRef.current;
    const wCss = canvas?.clientWidth ?? window.innerWidth;
    const hCss = canvas?.clientHeight ?? window.innerHeight;
    const padX = Math.min(120, wCss * 0.12);
    const padY = Math.min(110, hCss * 0.14);
    const availW = Math.max(120, wCss - padX * 2);
    const availH = Math.max(120, hCss - padY * 2);
    const contentW = Math.max(40, maxX - minX);
    const contentH = Math.max(40, maxY - minY);
    const nextZoom = Math.min(2, Math.max(MIN_ZOOM, Math.min(availW / contentW, availH / contentH)));
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    updateCamera({
      x: centerX - wCss / (2 * nextZoom),
      y: centerY - hCss / (2 * nextZoom),
      zoom: nextZoom,
    });
  }, [updateCamera]);

  // Keyboard shortcuts: Space to pan, Escape to dismiss selection, Ctrl/Cmd+Z undo, Ctrl+Y / Cmd+Shift+Z redo.
  useEffect(() => {
    function isEditing(target: EventTarget | null): boolean {
      const el = target as HTMLElement | null;
      return Boolean(
        el &&
          (el.tagName === "INPUT" ||
            el.tagName === "TEXTAREA" ||
            el.tagName === "SELECT" ||
            el.isContentEditable)
      );
    }

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setConfirmingClear(false);
        if (isTutor) dismissSelection();
        clearMoveSelection();
        return;
      }
      if (isEditing(e.target)) return;

      if (e.code === "Space") {
        e.preventDefault();
        if (!spaceHeldRef.current) {
          spaceHeldRef.current = true;
          setSpaceHeld(true);
        }
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          void handleRedo();
        } else {
          void handleUndo();
        }
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        void handleRedo();
      }
    }

    function onKeyUp(e: KeyboardEvent) {
      if (e.code === "Space") {
        spaceHeldRef.current = false;
        setSpaceHeld(false);
      }
    }

    function onBlur() {
      spaceHeldRef.current = false;
      setSpaceHeld(false);
    }

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTutor, handleUndo, handleRedo, onReviewSelect, scheduleDraw]);

  useEffect(() => {
    if (!confirmingClear) return;
    const timer = window.setTimeout(() => setConfirmingClear(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmingClear]);

  async function handleClear() {
    setConfirmingClear(false);
    dismissSelection();
    strokesRef.current = [];
    undoStackRef.current = [];
    redoStackRef.current = [];
    remoteDraftsRef.current.clear();
    currentStrokeRef.current = null;
    clearMoveSelection();
    syncUndoRedoState();
    scheduleDraw();
    channelRef.current?.send({
      type: "broadcast",
      event: "clear",
      payload: {},
    });
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const { error } = await supabase
        .from("board_strokes")
        .delete()
        .eq("room_id", roomId);
      if (!error) {
        lastError = null;
        break;
      }
      lastError = error;
      console.error(
        `Board: failed to clear board_strokes (attempt ${attempt}/2)`,
        error
      );
    }
    if (lastError !== null) showPersistError();
  }

  async function handleToggleLock() {
    const next = !locked;
    setLocked(next);
    channelRef.current?.send({
      type: "broadcast",
      event: "lock",
      payload: { locked: next },
    });
    const { error } = await supabase
      .from("rooms")
      .update({ locked: next })
      .eq("id", roomId);
    if (error) {
      console.error("Board: failed to update rooms.locked", error);
      setLocked(!next); // revert optimistic update
    }
  }

  // ---------- render ----------

  const toolBtnClass = (active: boolean) =>
    `rounded-xl px-3 py-1.5 text-xs font-bold transition-colors ${
      active
        ? "bg-[#F9E7DF] text-[#B5532F]"
        : "text-[#3D3129] hover:bg-[#F5ECE2]"
    }`;

  const colorLabels = [
    "Black",
    "Blue",
    "Red",
    "Green",
    "Orange",
    "Purple",
    "Pink",
    "Teal",
  ];
  const primaryColors = PEN_COLORS.slice(0, 3);
  const extraColors = PEN_COLORS.slice(3);
  const isExtraColorSelected = extraColors.includes(penColor);
  const sizeOptions =
    tool === "text"
      ? [
          { label: "Small", value: TEXT_SIZES.small },
          { label: "Medium", value: TEXT_SIZES.medium },
          { label: "Large", value: TEXT_SIZES.large },
        ]
      : [
          { label: "Small", value: PEN_WIDTHS.small },
          { label: "Medium", value: PEN_WIDTHS.medium },
          { label: "Large", value: PEN_WIDTHS.large },
        ];

  const canvasCursor = isPanning
    ? "grabbing"
    : spaceHeld
      ? "grab"
      : isMovingStrokes
        ? "grabbing"
        : tool === "move"
          ? hoveringMoveBox
            ? "move"
            : "default"
          : tool === "select"
            ? "crosshair"
            : tool === "text"
              ? "text"
              : "default";

  const checkingScreenPos = checkingRect
    ? worldToScreen(checkingRect.x, checkingRect.y, camera)
    : null;
  const textEditorScreenPos = textEditor
    ? worldToScreen(textEditor.x, textEditor.y, camera)
    : null;

  return (
    <div
      ref={bgRef}
      className="room-dotted-bg relative h-full w-full overflow-hidden select-none"
    >
      {/* Full-viewport infinite canvas */}
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full touch-none"
        style={{ cursor: canvasCursor }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onContextMenu={(e) => e.preventDefault()}
      />

      {/* Non-blocking "Checking..." badge positioned at the world rect's screen coords */}
      {checkingScreenPos && (
        <div
          className="pointer-events-none absolute z-20 -translate-y-full rounded-full bg-[#B5532F] px-2.5 py-1 text-xs font-bold text-white shadow-sm"
          style={{
            left: checkingScreenPos[0],
            top: Math.max(36, checkingScreenPos[1] - 6),
          }}
        >
          Checking...
        </div>
      )}

      {/* World-anchored rings + constant-screen-size NoteBoxes */}
      <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
        {children?.(camera)}
      </div>

      {/* Live inline text editor anchored in world coordinates */}
      {textEditor && textEditorScreenPos && (
        <div
          className="pointer-events-auto absolute z-25 flex flex-col items-start gap-1.5"
          style={{
            left: Math.max(12, Math.min(textEditorScreenPos[0], typeof window !== "undefined" ? window.innerWidth - 220 : textEditorScreenPos[0])),
            top: Math.max(12, textEditorScreenPos[1]),
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          <textarea
            ref={textAreaRef}
            value={textEditor.value}
            rows={Math.max(1, textEditor.value.split("\n").length)}
            placeholder="Type text..."
            aria-label="Whiteboard text input"
            onChange={(e) => {
              const nextVal = e.target.value;
              setTextEditor((prev) =>
                prev ? { ...prev, value: nextVal } : prev
              );
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") {
                e.preventDefault();
                cancelTextEditor();
              } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                commitTextEditor(textEditor);
              }
            }}
            className="min-w-[200px] max-w-[min(480px,calc(100vw-24px))] resize rounded-xl border-2 border-dashed border-[#B5532F] bg-transparent px-2.5 py-1.5 font-semibold outline-none placeholder:text-[#A5978B]"
            style={{
              color: textEditor.color,
              fontSize: `${Math.max(12, Math.round(textEditor.fontSize * camera.zoom))}px`,
              lineHeight: 1.35,
              fontFamily: TEXT_FONT_FAMILY,
            }}
          />
          <div className="flex items-center gap-1.5 rounded-xl border border-[#EADFD3] bg-[#FFFDF9] px-2 py-1 text-[11px] shadow-sm">
            <button
              type="button"
              onClick={() => commitTextEditor(textEditor)}
              className="rounded-lg bg-[#B5532F] px-2.5 py-0.5 font-bold text-white transition-colors hover:bg-[#9E4524]"
            >
              Done
            </button>
            <button
              type="button"
              onClick={cancelTextEditor}
              className="rounded-lg px-2 py-0.5 font-semibold text-[#6E5C4D] transition-colors hover:bg-[#F5ECE2]"
            >
              Cancel
            </button>
            <span className="hidden pl-1 text-[#8A7766] sm:inline">
              Ctrl+Enter to place
            </span>
          </div>
        </div>
      )}

      {/* ---- Floating HUD (all panels sit over the full-screen canvas) ---- */}
      <div className="pointer-events-none fixed inset-0 z-30 flex flex-col justify-between p-2.5 sm:p-4">
        {/* Top HUD stack */}
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 xl:grid-cols-[1fr_auto_1fr] xl:items-start xl:gap-3">
            {/* Top-left: Back, Subject · Form + Chapter, Role chip */}
            <div className="floating-panel pointer-events-auto col-start-1 row-start-1 flex min-w-0 max-w-full items-center gap-2 justify-self-start rounded-2xl px-2.5 py-1.5 sm:gap-3 sm:px-3 sm:py-2">
              <Link
                href={isTutor ? "/dashboard" : "/vault"}
                aria-label="Back"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#EADFD3] bg-[#FFFDF9] text-sm font-bold text-[#3D3129] transition-colors hover:bg-[#F7EFE6]"
              >
                ←
              </Link>
              <div className="min-w-0 leading-tight">
                <div className="truncate text-xs font-extrabold text-[#2D241E] sm:text-sm">
                  {roomSubject ?? "Chemistry"} · Form {roomForm ?? 4}
                </div>
                {roomChapter && (
                  <div className="max-w-[140px] truncate text-[11px] font-medium text-[#7C6D60] sm:max-w-[200px] sm:text-xs">
                    {roomChapter}
                  </div>
                )}
              </div>
              <span className="hidden shrink-0 rounded-full bg-[#F3EAE0] px-2.5 py-1 text-[11px] font-bold text-[#6E5C4D] md:inline-flex">
                {isTutor ? "Tutor view" : "Student view"}
              </span>
            </div>

            {/* Top-centre (desktop) / Row 2 (mobile & tablet): Primary toolbar */}
            <div className="floating-panel pointer-events-auto col-span-2 row-start-2 flex max-w-full items-center gap-1 overflow-x-auto justify-self-center rounded-2xl px-2 py-1.5 xl:col-span-1 xl:col-start-2 xl:row-start-1">
              <button
                type="button"
                className={`shrink-0 whitespace-nowrap ${toolBtnClass(tool === "pen")}`}
                onClick={() => selectTool("pen")}
              >
                Pen
              </button>
              <button
                type="button"
                className={`shrink-0 whitespace-nowrap ${toolBtnClass(tool === "eraser")}`}
                onClick={() => selectTool("eraser")}
              >
                Eraser
              </button>
              <button
                type="button"
                title="Click anywhere on the board to type text"
                className={`shrink-0 whitespace-nowrap ${toolBtnClass(tool === "text")}`}
                onClick={() => selectTool("text")}
              >
                Text
              </button>
              <button
                type="button"
                title="Select and move drawings (hold Space to pan)"
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap ${toolBtnClass(tool === "move")}`}
                onClick={() => selectTool("move")}
              >
                <svg
                  viewBox="0 0 16 16"
                  className="h-3.5 w-3.5 shrink-0"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path d="M3 2l10 5.5-4.3 1.4L7.3 13 3 2z" />
                </svg>
                Select
              </button>
              {isTutor && (
                <button
                  type="button"
                  className={`shrink-0 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-bold text-white shadow-xs transition-colors sm:px-3.5 ${
                    tool === "select"
                      ? "bg-[#9E4524] ring-2 ring-[#B5532F]/35"
                      : "bg-[#B5532F] hover:bg-[#9E4524]"
                  }`}
                  onClick={() => selectTool("select")}
                >
                  <span className="sm:hidden">Review</span>
                  <span className="hidden sm:inline">Review a step</span>
                </button>
              )}
              {isTutor && selection && (
                <button
                  type="button"
                  className="shrink-0 whitespace-nowrap rounded-xl border border-[#B5532F]/40 bg-[#FDF2EC] px-2.5 py-1.5 text-xs font-bold text-[#B5532F] transition-colors hover:bg-[#F9E7DF]"
                  onClick={dismissSelection}
                >
                  Dismiss
                </button>
              )}
              <div className="mx-0.5 h-5 w-px shrink-0 bg-[#EADFD3]" />
              <button
                type="button"
                disabled={(locked && !isTutor) || !canUndo}
                className="shrink-0 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-xs font-bold text-[#3D3129] transition-colors hover:bg-[#F5ECE2] disabled:cursor-default disabled:text-[#B8A99B] disabled:hover:bg-transparent"
                onClick={() => void handleUndo()}
              >
                Undo
              </button>
              <button
                type="button"
                disabled={(locked && !isTutor) || !canRedo}
                className="shrink-0 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-xs font-bold text-[#3D3129] transition-colors hover:bg-[#F5ECE2] disabled:cursor-default disabled:text-[#B8A99B] disabled:hover:bg-transparent"
                onClick={() => void handleRedo()}
              >
                Redo
              </button>
            </div>

            {/* Top-right: Live student presence chip, Copy link, Log out */}
            <div className="floating-panel pointer-events-auto col-start-2 row-start-1 flex items-center gap-1.5 justify-self-end rounded-2xl px-2 py-1.5 sm:gap-2 sm:px-3 xl:col-start-3">
              {isTutor && (
                <span
                  title={
                    onlineStudentCount !== undefined && onlineStudentCount > 0
                      ? `${onlineStudentCount} student${onlineStudentCount === 1 ? "" : "s"} online now (${studentCount} joined)`
                      : `${studentCount} student${studentCount === 1 ? "" : "s"} joined`
                  }
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#F3EAE0] px-2.5 py-1 text-xs font-semibold text-[#6E5C4D]"
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      onlineStudentCount !== undefined && onlineStudentCount > 0
                        ? "bg-[#2F6842]"
                        : "bg-[#B8A99B]"
                    }`}
                    aria-hidden="true"
                  />
                  <span className="sm:hidden">
                    {onlineStudentCount !== undefined && onlineStudentCount > 0
                      ? onlineStudentCount
                      : studentCount}
                  </span>
                  <span className="hidden sm:inline">
                    {onlineStudentCount !== undefined && onlineStudentCount > 0
                      ? `${onlineStudentCount} online`
                      : `${studentCount} student${studentCount === 1 ? "" : "s"} joined`}
                  </span>
                </span>
              )}
              {isTutor && (
                <CopyLinkButton
                  roomId={roomId}
                  variant="floating"
                  label="Copy link"
                />
              )}
              <LogoutButton className="shrink-0 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-xs font-bold text-[#5C4E43] transition-colors hover:bg-[#F5ECE2] hover:text-[#2D241E]" />
            </div>
          </div>

          {/* Mobile & tablet pen/text sub-toolbar (single compact pill below primary toolbar) */}
          {(tool === "pen" || tool === "text") && (
            <div className="floating-panel pointer-events-auto flex flex-wrap items-center justify-center gap-2.5 self-center rounded-2xl px-3 py-2 xl:hidden">
              <div className="flex flex-wrap items-center gap-2">
                {(showMoreColors ? PEN_COLORS : primaryColors).map((c, i) => {
                  const selected = penColor === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      title={`${colorLabels[i] ?? c} ${tool === "text" ? "text" : "pen"}`}
                      aria-label={`${colorLabels[i] ?? c} ${tool === "text" ? "text" : "pen"}`}
                      onClick={() => {
                        setPenColor(c);
                        if (tool === "text") {
                          setTextEditor((prev) =>
                            prev ? { ...prev, color: c } : prev
                          );
                        } else {
                          setTool("pen");
                        }
                      }}
                      className={`h-5 w-5 rounded-full ring-1 ring-inset ring-black/10 transition-all ${
                        selected
                          ? "scale-110 ring-2 ring-[#2D241E] ring-offset-2 ring-offset-[#FFFDF9]"
                          : "hover:scale-110"
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  );
                })}
                <button
                  type="button"
                  title={showMoreColors ? "Show fewer colours" : "More colours"}
                  aria-label={showMoreColors ? "Show fewer colours" : "More colours"}
                  aria-expanded={showMoreColors}
                  onClick={() => setShowMoreColors((prev) => !prev)}
                  className={`flex h-5 w-5 items-center justify-center rounded-full border text-[11px] font-extrabold transition-all ${
                    !showMoreColors && isExtraColorSelected
                      ? "scale-105 border-[#2D241E] text-white ring-2 ring-[#2D241E] ring-offset-2 ring-offset-[#FFFDF9]"
                      : "border-dashed border-[#CBBBA9] bg-[#F7EFE6] text-[#6E5C4D] hover:border-[#B5532F] hover:text-[#B5532F]"
                  }`}
                  style={
                    !showMoreColors && isExtraColorSelected
                      ? { backgroundColor: penColor }
                      : undefined
                  }
                >
                  {showMoreColors ? "−" : "+"}
                </button>
              </div>
              <div className="h-4 w-px bg-[#EADFD3]" />
              <div className="inline-flex items-center rounded-xl border border-[#EADFD3] bg-[#F6EFE6] p-0.5">
                {sizeOptions.map(({ label, value }) => {
                  const isSelected =
                    tool === "text" ? textSize === value : penWidth === value;
                  return (
                    <button
                      key={label}
                      type="button"
                      className={`rounded-[10px] px-2.5 py-1 text-[11px] font-bold transition-all ${
                        isSelected
                          ? "bg-[#FFFDF9] text-[#B5532F] shadow-xs"
                          : "text-[#6E5C4D] hover:text-[#3A2F2A]"
                      }`}
                      onClick={() => {
                        if (tool === "text") {
                          setTextSize(value);
                          setTextEditor((prev) =>
                            prev ? { ...prev, fontSize: value } : prev
                          );
                        } else {
                          setTool("pen");
                          setPenWidth(value);
                        }
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Status banners (non-blocking, neatly stacked below top HUD) */}
          {(persistError || statusBanners) && (
            <div className="flex max-w-full flex-col items-center gap-2 self-center">
              {persistError && (
                <div className="pointer-events-auto flex items-center gap-3 rounded-xl border border-[#E08A7A] bg-[#FDECE8] px-3.5 py-2 text-xs font-medium text-[#A63320] shadow-sm">
                  <span>{persistError}</span>
                  <button
                    type="button"
                    onClick={() => setPersistError(null)}
                    className="font-bold underline"
                  >
                    Dismiss
                  </button>
                </div>
              )}
              {statusBanners}
            </div>
          )}
        </div>

        {/* Desktop left panel: Colour dots & Thickness / Text size */}
        <div className="floating-panel pointer-events-auto fixed left-4 top-24 hidden w-[204px] flex-col gap-3 rounded-2xl p-3.5 xl:flex">
          <div>
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-[11px] font-bold tracking-wide text-[#8A7766] uppercase">
                Colour
              </span>
              <span
                className="h-2.5 w-2.5 rounded-full ring-1 ring-black/10"
                style={{ backgroundColor: penColor }}
                aria-hidden="true"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              {primaryColors.map((c, i) => {
                const selected =
                  (tool === "pen" || tool === "text") && penColor === c;
                return (
                  <button
                    key={c}
                    type="button"
                    title={`${colorLabels[i] ?? c} ${tool === "text" ? "text" : "pen"}`}
                    aria-label={`${colorLabels[i] ?? c} ${tool === "text" ? "text" : "pen"}`}
                    onClick={() => {
                      setPenColor(c);
                      if (tool === "text") {
                        setTextEditor((prev) =>
                          prev ? { ...prev, color: c } : prev
                        );
                      } else {
                        setTool("pen");
                      }
                    }}
                    className={`h-7 w-7 rounded-full ring-1 ring-inset ring-black/10 transition-all ${
                      selected
                        ? "scale-110 ring-2 ring-[#2D241E] ring-offset-2 ring-offset-[#FFFDF9]"
                        : "hover:scale-110"
                    }`}
                    style={{ backgroundColor: c }}
                  />
                );
              })}
              <button
                type="button"
                title={showMoreColors ? "Show fewer colours" : "More colours"}
                aria-label={showMoreColors ? "Show fewer colours" : "More colours"}
                aria-expanded={showMoreColors}
                onClick={() => setShowMoreColors((prev) => !prev)}
                className={`flex h-7 w-7 items-center justify-center rounded-full border text-xs font-extrabold transition-all ${
                  !showMoreColors &&
                  (tool === "pen" || tool === "text") &&
                  isExtraColorSelected
                    ? "scale-105 border-[#2D241E] text-white ring-2 ring-[#2D241E] ring-offset-2 ring-offset-[#FFFDF9]"
                    : "border-dashed border-[#CBBBA9] bg-[#F7EFE6] text-[#6E5C4D] hover:border-[#B5532F] hover:text-[#B5532F]"
                }`}
                style={
                  !showMoreColors &&
                  (tool === "pen" || tool === "text") &&
                  isExtraColorSelected
                    ? { backgroundColor: penColor }
                    : undefined
                }
              >
                {showMoreColors ? "−" : "+"}
              </button>
            </div>
            {showMoreColors && (
              <div className="mt-2.5 grid grid-cols-5 place-items-center gap-1.5 rounded-xl border border-[#EFE5DA] bg-[#FBF6EF] p-2">
                {extraColors.map((c, i) => {
                  const label = colorLabels[i + 3] ?? c;
                  const selected =
                    (tool === "pen" || tool === "text") && penColor === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      title={`${label} ${tool === "text" ? "text" : "pen"}`}
                      aria-label={`${label} ${tool === "text" ? "text" : "pen"}`}
                      onClick={() => {
                        setPenColor(c);
                        if (tool === "text") {
                          setTextEditor((prev) =>
                            prev ? { ...prev, color: c } : prev
                          );
                        } else {
                          setTool("pen");
                        }
                      }}
                      className={`h-6 w-6 rounded-full ring-1 ring-inset ring-black/10 transition-all ${
                        selected
                          ? "scale-110 ring-2 ring-[#2D241E] ring-offset-2 ring-offset-[#FBF6EF]"
                          : "hover:scale-110"
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  );
                })}
              </div>
            )}
          </div>
          <div className="h-px bg-[#EFE5DA]" />
          <div>
            <div className="mb-2 text-[11px] font-bold tracking-wide text-[#8A7766] uppercase">
              {tool === "text" ? "Text size" : "Size"}
            </div>
            <div className="grid grid-cols-3 rounded-xl border border-[#EADFD3] bg-[#F6EFE6] p-0.5">
              {sizeOptions.map(({ label, value }) => {
                const isSelected =
                  tool === "text"
                    ? textSize === value
                    : tool === "pen" && penWidth === value;
                return (
                  <button
                    key={label}
                    type="button"
                    className={`rounded-[10px] py-1.5 text-[11px] font-bold transition-all ${
                      isSelected
                        ? "bg-[#FFFDF9] text-[#B5532F] shadow-xs"
                        : "text-[#6E5C4D] hover:text-[#3A2F2A]"
                    }`}
                    onClick={() => {
                      if (tool === "text") {
                        setTextSize(value);
                        setTextEditor((prev) =>
                          prev ? { ...prev, fontSize: value } : prev
                        );
                      } else {
                        setTool("pen");
                        setPenWidth(value);
                      }
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Bottom HUD row */}
        <div className="grid w-full grid-cols-2 items-center gap-2 xl:grid-cols-[1fr_auto_1fr]">
          {/* Bottom-left: Zoom controls & Fit to content */}
          <div className="floating-panel pointer-events-auto col-start-1 row-start-2 flex items-center gap-0.5 justify-self-start rounded-2xl px-2 py-1.5 text-xs sm:gap-1 sm:px-2.5 xl:col-start-1 xl:row-start-1">
            <button
              type="button"
              aria-label="Zoom out"
              disabled={camera.zoom <= MIN_ZOOM}
              onClick={() => handleZoomBy(1 / 1.25)}
              className="rounded-lg px-2 py-1 font-bold text-[#3D3129] transition-colors hover:bg-[#F5ECE2] disabled:cursor-default disabled:text-[#B3A496] disabled:hover:bg-transparent"
            >
              −
            </button>
            <span className="min-w-[40px] text-center font-bold text-[#3D3129] sm:min-w-[44px]">
              {Math.round(camera.zoom * 100)}%
            </span>
            <button
              type="button"
              aria-label="Zoom in"
              disabled={camera.zoom >= MAX_ZOOM}
              onClick={() => handleZoomBy(1.25)}
              className="rounded-lg px-2 py-1 font-bold text-[#3D3129] transition-colors hover:bg-[#F5ECE2] disabled:cursor-default disabled:text-[#B3A496] disabled:hover:bg-transparent"
            >
              +
            </button>
            <div className="mx-0.5 h-4 w-px bg-[#EADFD3] sm:mx-1" />
            <button
              type="button"
              onClick={handleFitToContent}
              className="whitespace-nowrap rounded-lg px-2 py-1 font-bold text-[#3D3129] transition-colors hover:bg-[#F5ECE2]"
            >
              <span className="sm:hidden">Fit</span>
              <span className="hidden sm:inline">Fit to content</span>
            </button>
          </div>

          {/* Bottom-centre: Tutor screen-share pill / Student locked pill */}
          {((locked && !isTutor) || isTutor) && (
            <div className="col-span-2 row-start-1 flex flex-col items-center gap-1.5 justify-self-center xl:col-span-1 xl:col-start-2 xl:row-start-1">
              {locked && !isTutor && (
                <div className="pointer-events-auto rounded-full border border-[#EBD6BE] bg-[#FDF2E6] px-3.5 py-1.5 text-center text-[11px] font-semibold text-[#9A6338] shadow-xs sm:text-xs">
                  Board locked by tutor — you can watch but not draw.
                </div>
              )}
              {isTutor && (
                <div className="pointer-events-auto rounded-full border border-[#EBD6BE] bg-[#FDF2E6] px-3.5 py-1.5 text-center text-[11px] font-semibold text-[#9A6338] shadow-xs sm:text-xs">
                  Don&apos;t screen-share this tab
                </div>
              )}
            </div>
          )}

          {/* Bottom-right (tutor only): Lock board, Clear (two-step confirmation) */}
          {isTutor && (
            <div className="floating-panel pointer-events-auto col-start-2 row-start-2 flex items-center gap-1.5 justify-self-end rounded-2xl px-2 py-1.5 sm:px-2.5 xl:col-start-3 xl:row-start-1">
              <button
                type="button"
                className={`whitespace-nowrap rounded-xl px-2.5 py-1.5 text-xs font-bold transition-colors sm:px-3 ${
                  locked
                    ? "bg-[#FDF2EC] text-[#B5532F]"
                    : "text-[#3D3129] hover:bg-[#F5ECE2]"
                }`}
                onClick={handleToggleLock}
              >
                <span className="sm:hidden">{locked ? "Unlock" : "Lock"}</span>
                <span className="hidden sm:inline">
                  {locked ? "Unlock board" : "Lock board"}
                </span>
              </button>
              <div className="h-4 w-px bg-[#EADFD3]" />
              {confirmingClear ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="whitespace-nowrap rounded-xl bg-[#B5532F] px-2.5 py-1.5 text-xs font-bold text-white transition-colors hover:bg-[#9E4524]"
                    onClick={() => void handleClear()}
                  >
                    Confirm clear
                  </button>
                  <button
                    type="button"
                    className="whitespace-nowrap rounded-xl px-2 py-1.5 text-xs font-bold text-[#6E5C4D] transition-colors hover:bg-[#F5ECE2]"
                    onClick={() => setConfirmingClear(false)}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="whitespace-nowrap rounded-xl px-2.5 py-1.5 text-xs font-bold text-[#B5532F] transition-colors hover:bg-[#FDF2EC] sm:px-3"
                  onClick={() => setConfirmingClear(true)}
                >
                  Clear
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
