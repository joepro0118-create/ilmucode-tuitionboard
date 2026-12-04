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
  applyOps,
  isBoardOp,
  isStroke,
  screenToWorld,
  worldToScreen,
} from "@/lib/board-types";
import type { BoardOp, Camera, Stroke, WorldRect } from "@/lib/board-types";
import { isSharedNote } from "@/lib/note-types";
import type { SharedNote } from "@/lib/note-types";

type Tool = "pen" | "eraser" | "move" | "select";

const PROGRESS_THROTTLE_MS = 40;
const ERASER_COLOR = "#ffffff"; // white on offscreen PNG crops
const MIN_SELECTION_SCREEN_PX = 12; // ignore tiny accidental clicks
const CROP_MAX_SIDE = 1024; // longest side of exported PNG crop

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
  for (let i = 1; i < stroke.points.length; i++) {
    const [x, y] = stroke.points[i];
    ctx.lineTo(x, y);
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
 * `rect`, scaled so the longest side is at most 1024px.
 */
function cropSelectionToDataUrl(
  strokes: Stroke[],
  rect: WorldRect
): string | null {
  if (rect.w < 1 || rect.h < 1) return null;

  const cropBounds: Bounds = {
    minX: rect.x,
    minY: rect.y,
    maxX: rect.x + rect.w,
    maxY: rect.y + rect.h,
  };
  let hasVisibleInk = false;
  for (const s of strokes) {
    if (s.tool === "eraser") continue;
    const b = getStrokeBounds(s);
    if (b && boundsIntersect(b, cropBounds)) {
      hasVisibleInk = true;
      break;
    }
  }
  if (!hasVisibleInk) return null;

  const maxSide = Math.max(rect.w, rect.h);
  const scale = Math.min(2, CROP_MAX_SIDE / maxSide);
  const outW = Math.max(1, Math.min(CROP_MAX_SIDE, Math.round(rect.w * scale)));
  const outH = Math.max(1, Math.min(CROP_MAX_SIDE, Math.round(rect.h * scale)));

  const off = document.createElement("canvas");
  off.width = outW;
  off.height = outH;
  const ctx = off.getContext("2d");
  if (!ctx) return null;

  // Opaque white background (eraser strokes draw white here).
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, outW, outH);

  const sx = outW / rect.w;
  const sy = outH / rect.h;
  ctx.setTransform(sx, 0, 0, sy, -rect.x * sx, -rect.y * sy);

  for (const s of strokes) {
    const b = getStrokeBounds(s);
    if (b && boundsIntersect(b, cropBounds)) {
      drawStrokeWorld(ctx, s, true);
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  return off.toDataURL("image/png");
}

export default function Board({
  roomId,
  userId,
  isTutor,
  initialLocked,
  initialOps,
  roomSubject,
  roomForm,
  roomChapter,
  studentCount = 0,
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
  isTutor: boolean;
  initialLocked: boolean;
  initialOps: BoardOp[];
  roomSubject?: string;
  roomForm?: number;
  roomChapter?: string;
  studentCount?: number;
  statusBanners?: React.ReactNode;
  onReviewSelect?: (
    rect: WorldRect | null,
    cropDataUrl?: string | null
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
  const redoStackRef = useRef<Stroke[]>([]);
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
  const [penWidth, setPenWidth] = useState<number>(PEN_WIDTHS.thin);
  const [locked, setLocked] = useState<boolean>(initialLocked);
  const [selection, setSelection] = useState<WorldRect | null>(null);
  const [persistError, setPersistError] = useState<string | null>(null);
  const [spaceHeld, setSpaceHeld] = useState<boolean>(false);
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const [isMovingStrokes, setIsMovingStrokes] = useState<boolean>(false);
  const [hoveringMoveBox, setHoveringMoveBox] = useState<boolean>(false);
  const [canUndo, setCanUndo] = useState<boolean>(() =>
    strokesRef.current.some((s) => s.authorId === userId)
  );
  const [canRedo, setCanRedo] = useState<boolean>(false);

  const syncUndoRedoState = useCallback(() => {
    setCanUndo(strokesRef.current.some((s) => s.authorId === userId));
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
      if (op.type === "stroke") {
        pendingStrokeIdsRef.current.add(op.stroke.id);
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
        if (op.type === "stroke") {
          pendingStrokeIdsRef.current.delete(op.stroke.id);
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
    const { data: rows, error } = await supabase
      .from("board_strokes")
      .select("data")
      .eq("room_id", roomId)
      .order("created_at", { ascending: true });
    if (error) {
      console.error("Board: failed to reload strokes", error);
      return;
    }
    const ops = (rows ?? []).map((row) => row.data).filter(isBoardOp);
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
  useEffect(() => {
    onSharedNoteRef.current = onSharedNote;
    onSharedNoteDeleteRef.current = onSharedNoteDelete;
  }, [onSharedNote, onSharedNoteDelete]);

  useEffect(() => {
    const channel = supabase.channel(`room:${roomId}`, {
      config: { broadcast: { self: false } },
    });
    channelRef.current = channel;

    channel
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
    const minWorld = MIN_SELECTION_SCREEN_PX / cameraRef.current.zoom;
    if (rect && Math.max(rect.w, rect.h) >= minWorld) {
      selectionRef.current = rect;
      setSelection(rect);
      const cropDataUrl = cropSelectionToDataUrl(strokesRef.current, rect);
      onReviewSelect?.(rect, cropDataUrl);
    }
    scheduleDraw();
  }

  function finishStroke(stroke: Stroke) {
    currentStrokeRef.current = null;
    if (strokesRef.current.some((s) => s.id === stroke.id)) return;
    strokesRef.current = [...strokesRef.current, stroke];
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

  function selectTool(next: Tool) {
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

    // Locked board: only the tutor can draw or move strokes.
    if (locked && !isTutor) return;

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
    const last = stroke.points[stroke.points.length - 1];
    // Drop sub-pixel jitter (~1.5 screen px) so stroke payloads stay small.
    const minWorldDelta = 1.5 / cameraRef.current.zoom;
    if (
      Math.abs(worldPos[0] - last[0]) < minWorldDelta &&
      Math.abs(worldPos[1] - last[1]) < minWorldDelta
    ) {
      return;
    }
    stroke.points.push(worldPos);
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
          channelRef.current?.send({
            type: "broadcast",
            event: "strokes_move",
            payload: { strokes: movedStrokes },
          });
          for (const s of movedStrokes) {
            void persistOp({ v: 2, type: "stroke", stroke: s });
          }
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
        // Marquee select: pick all strokes intersecting the dragged rectangle.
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
    for (let i = strokesRef.current.length - 1; i >= 0; i--) {
      const stroke = strokesRef.current[i];
      if (stroke.authorId !== userId) continue;
      strokesRef.current = strokesRef.current.filter((s) => s.id !== stroke.id);
      redoStackRef.current.push(stroke);
      syncUndoRedoState();
      scheduleDraw();
      channelRef.current?.send({
        type: "broadcast",
        event: "undo",
        payload: { strokeId: stroke.id },
      });
      await persistOp({ v: 2, type: "undo", strokeId: stroke.id });
      return;
    }
  }, [locked, isTutor, userId, syncUndoRedoState, scheduleDraw, persistOp]);

  const handleRedo = useCallback(async () => {
    if (locked && !isTutor) return;
    const stroke = redoStackRef.current.pop();
    if (!stroke) return;
    if (!strokesRef.current.some((s) => s.id === stroke.id)) {
      strokesRef.current = [...strokesRef.current, stroke];
    }
    syncUndoRedoState();
    scheduleDraw();
    channelRef.current?.send({
      type: "broadcast",
      event: "stroke_end",
      payload: { stroke },
    });
    await persistOp({ v: 2, type: "stroke", stroke });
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

  async function handleClear() {
    strokesRef.current = [];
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

  const colorLabels = ["Black", "Red", "Blue"];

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
            : "default";

  const checkingScreenPos = checkingRect
    ? worldToScreen(checkingRect.x, checkingRect.y, camera)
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

      {/* ---- Floating HUD (all panels sit over the full-screen canvas) ---- */}
      <div className="pointer-events-none fixed inset-0 z-30">
        {/* Top-left: Back, Subject · Form + Chapter, Role chip */}
        <div className="floating-panel pointer-events-auto absolute left-4 top-4 flex items-center gap-3 rounded-2xl px-3 py-2">
          <Link
            href={isTutor ? "/dashboard" : "/vault"}
            aria-label="Back"
            className="flex h-8 w-8 items-center justify-center rounded-xl border border-[#EADFD3] bg-[#FFFDF9] text-sm font-bold text-[#3D3129] transition-colors hover:bg-[#F7EFE6]"
          >
            ←
          </Link>
          <div className="leading-tight">
            <div className="text-sm font-extrabold text-[#2D241E]">
              {roomSubject ?? "Chemistry"} · Form {roomForm ?? 4}
            </div>
            {roomChapter && (
              <div className="max-w-[200px] truncate text-xs font-medium text-[#7C6D60]">
                {roomChapter}
              </div>
            )}
          </div>
          <span className="rounded-full bg-[#F3EAE0] px-2.5 py-1 text-[11px] font-bold text-[#6E5C4D]">
            {isTutor ? "Tutor view" : "Student view"}
          </span>
        </div>

        {/* Top-centre: Primary toolbar */}
        <div className="floating-panel pointer-events-auto absolute left-1/2 top-4 flex -translate-x-1/2 items-center gap-1 rounded-2xl px-2 py-1.5">
          <button
            type="button"
            className={toolBtnClass(tool === "pen")}
            onClick={() => selectTool("pen")}
          >
            Pen
          </button>
          <button
            type="button"
            className={toolBtnClass(tool === "eraser")}
            onClick={() => selectTool("eraser")}
          >
            Eraser
          </button>
          <button
            type="button"
            title="Select and move drawings (hold Space to pan)"
            className={`inline-flex items-center gap-1.5 ${toolBtnClass(tool === "move")}`}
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
              className={`rounded-xl px-3.5 py-1.5 text-xs font-bold text-white shadow-xs transition-colors ${
                tool === "select"
                  ? "bg-[#9E4524] ring-2 ring-[#B5532F]/35"
                  : "bg-[#B5532F] hover:bg-[#9E4524]"
              }`}
              onClick={() => selectTool("select")}
            >
              Review a step
            </button>
          )}
          {isTutor && selection && (
            <button
              type="button"
              className="rounded-xl border border-[#B5532F]/40 bg-[#FDF2EC] px-2.5 py-1.5 text-xs font-bold text-[#B5532F] transition-colors hover:bg-[#F9E7DF]"
              onClick={dismissSelection}
            >
              Dismiss
            </button>
          )}
          <div className="mx-0.5 h-5 w-px bg-[#EADFD3]" />
          <button
            type="button"
            disabled={(locked && !isTutor) || !canUndo}
            className="rounded-xl px-2.5 py-1.5 text-xs font-bold text-[#3D3129] transition-colors hover:bg-[#F5ECE2] disabled:cursor-default disabled:text-[#B8A99B] disabled:hover:bg-transparent"
            onClick={() => void handleUndo()}
          >
            Undo
          </button>
          <button
            type="button"
            disabled={(locked && !isTutor) || !canRedo}
            className="rounded-xl px-2.5 py-1.5 text-xs font-bold text-[#3D3129] transition-colors hover:bg-[#F5ECE2] disabled:cursor-default disabled:text-[#B8A99B] disabled:hover:bg-transparent"
            onClick={() => void handleRedo()}
          >
            Redo
          </button>
        </div>

        {/* Top-right: Student count chip, Copy room link, Log out */}
        <div className="floating-panel pointer-events-auto absolute right-4 top-4 flex items-center gap-2 rounded-2xl px-3 py-1.5">
          {isTutor && (
            <span className="rounded-full bg-[#F3EAE0] px-2.5 py-1 text-xs font-semibold text-[#6E5C4D]">
              {studentCount} student{studentCount === 1 ? "" : "s"} joined
            </span>
          )}
          {isTutor && <CopyLinkButton roomId={roomId} variant="floating" />}
          <LogoutButton className="rounded-xl px-2.5 py-1.5 text-xs font-bold text-[#5C4E43] transition-colors hover:bg-[#F5ECE2] hover:text-[#2D241E]" />
        </div>

        {/* Status banners (non-blocking, below top-centre toolbar) */}
        {(persistError || statusBanners) && (
          <div className="absolute left-1/2 top-20 flex -translate-x-1/2 flex-col items-center gap-2">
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

        {/* Left panel: Colour dots & Thin / Thick */}
        <div className="floating-panel pointer-events-auto absolute left-4 top-24 flex flex-col gap-3 rounded-2xl p-3">
          <div>
            <div className="mb-2 text-[11px] font-bold text-[#8A7766]">
              Colour
            </div>
            <div className="flex items-center gap-2">
              {PEN_COLORS.map((c, i) => {
                const selected = tool === "pen" && penColor === c;
                return (
                  <button
                    key={c}
                    type="button"
                    title={`${colorLabels[i]} pen`}
                    aria-label={`${colorLabels[i]} pen`}
                    onClick={() => {
                      setTool("pen");
                      setPenColor(c);
                    }}
                    className={`h-6 w-6 rounded-full transition-transform ${
                      selected
                        ? "scale-105 ring-2 ring-[#2D241E] ring-offset-2 ring-offset-[#FFFDF9]"
                        : "hover:scale-105"
                    }`}
                    style={{ backgroundColor: c }}
                  />
                );
              })}
            </div>
          </div>
          <div>
            <div className="mb-2 text-[11px] font-bold text-[#8A7766]">
              Thickness
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className={`rounded-xl border px-2.5 py-1 text-xs font-bold transition-colors ${
                  tool === "pen" && penWidth === PEN_WIDTHS.thin
                    ? "border-[#B5532F] bg-[#FDF2EC] text-[#B5532F]"
                    : "border-[#EADFD3] bg-[#FFFDF9] text-[#5C4E43] hover:bg-[#F7EFE6]"
                }`}
                onClick={() => {
                  setTool("pen");
                  setPenWidth(PEN_WIDTHS.thin);
                }}
              >
                Thin
              </button>
              <button
                type="button"
                className={`rounded-xl border px-2.5 py-1 text-xs font-bold transition-colors ${
                  tool === "pen" && penWidth === PEN_WIDTHS.thick
                    ? "border-[#B5532F] bg-[#FDF2EC] text-[#B5532F]"
                    : "border-[#EADFD3] bg-[#FFFDF9] text-[#5C4E43] hover:bg-[#F7EFE6]"
                }`}
                onClick={() => {
                  setTool("pen");
                  setPenWidth(PEN_WIDTHS.thick);
                }}
              >
                Thick
              </button>
            </div>
          </div>
        </div>

        {/* Bottom-left: Zoom controls & Fit to content */}
        <div className="floating-panel pointer-events-auto absolute bottom-4 left-4 flex items-center gap-1 rounded-2xl px-2.5 py-1.5 text-xs">
          <button
            type="button"
            aria-label="Zoom out"
            disabled={camera.zoom <= MIN_ZOOM}
            onClick={() => handleZoomBy(1 / 1.25)}
            className="rounded-lg px-2 py-1 font-bold text-[#3D3129] transition-colors hover:bg-[#F5ECE2] disabled:cursor-default disabled:text-[#B3A496] disabled:hover:bg-transparent"
          >
            −
          </button>
          <span className="min-w-[44px] text-center font-bold text-[#3D3129]">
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
          <div className="mx-1 h-4 w-px bg-[#EADFD3]" />
          <button
            type="button"
            onClick={handleFitToContent}
            className="rounded-lg px-2 py-1 font-bold text-[#3D3129] transition-colors hover:bg-[#F5ECE2]"
          >
            Fit to content
          </button>
        </div>

        {/* Bottom-centre: Tutor screen-share pill / Student locked pill */}
        <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 flex-col items-center gap-1.5">
          {locked && !isTutor && (
            <div className="pointer-events-auto rounded-full border border-[#EBD6BE] bg-[#FDF2E6] px-3.5 py-1.5 text-xs font-semibold text-[#9A6338] shadow-xs">
              Board locked by tutor — you can watch but not draw.
            </div>
          )}
          {isTutor && (
            <div className="pointer-events-auto rounded-full border border-[#EBD6BE] bg-[#FDF2E6] px-3.5 py-1.5 text-xs font-semibold text-[#9A6338] shadow-xs">
              Don&apos;t screen-share this tab
            </div>
          )}
        </div>

        {/* Bottom-right (tutor only): Lock board, Clear */}
        {isTutor && (
          <div className="floating-panel pointer-events-auto absolute bottom-4 right-4 flex items-center gap-1.5 rounded-2xl px-2.5 py-1.5">
            <button
              type="button"
              className={`rounded-xl px-3 py-1.5 text-xs font-bold transition-colors ${
                locked
                  ? "bg-[#FDF2EC] text-[#B5532F]"
                  : "text-[#3D3129] hover:bg-[#F5ECE2]"
              }`}
              onClick={handleToggleLock}
            >
              {locked ? "Unlock board" : "Lock board"}
            </button>
            <div className="h-4 w-px bg-[#EADFD3]" />
            <button
              type="button"
              className="rounded-xl px-3 py-1.5 text-xs font-bold text-[#B5532F] transition-colors hover:bg-[#FDF2EC]"
              onClick={handleClear}
            >
              Clear
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
