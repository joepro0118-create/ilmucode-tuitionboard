"use client";

// PRIVACY RULE — AI review results and private notes must NEVER be sent on
// the room:{id} Realtime channel; they stay in the tutor's client state until
// the tutor presses Share. This component only ever broadcasts drawing data
// (stroke_progress, stroke_end, undo, clear, lock) and the EXPLICITLY shared
// note events `shared_note` / `shared_note_delete` — which carry only the
// SharedNote subset ({ id, rect, verdict, title, explanation, x, y }), never
// transcription, cropDataUrl, or raw /api/review results.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import CopyLinkButton from "@/components/CopyLinkButton";
import LogoutButton from "@/components/LogoutButton";
import {
  ERASER_WIDTH,
  PEN_COLORS,
  PEN_WIDTHS,
  applyOps,
  isBoardOp,
  isStroke,
} from "@/lib/board-types";
import type { BoardOp, NormalizedRect, Stroke } from "@/lib/board-types";
import { isSharedNote } from "@/lib/note-types";
import type { SharedNote } from "@/lib/note-types";

type Tool = "pen" | "eraser" | "select";

const PROGRESS_THROTTLE_MS = 40;
const ERASER_COLOR = "#ffffff"; // white so Step 4 PNG crops stay opaque
const MIN_SELECTION_SIZE = 0.01; // ignore tiny accidental clicks

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `s-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  wCss: number,
  hCss: number,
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
  ctx.lineWidth = Math.max(1, stroke.width * wCss);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (stroke.points.length === 1) {
    // Single tap: draw a dot.
    const [x, y] = stroke.points[0];
    ctx.beginPath();
    ctx.arc(x * wCss, y * hCss, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  ctx.beginPath();
  const [x0, y0] = stroke.points[0];
  ctx.moveTo(x0 * wCss, y0 * hCss);
  for (let i = 1; i < stroke.points.length; i++) {
    const [x, y] = stroke.points[i];
    ctx.lineTo(x * wCss, y * hCss);
  }
  ctx.stroke();
  ctx.restore();
}

function drawSelection(
  ctx: CanvasRenderingContext2D,
  rect: NormalizedRect,
  wCss: number,
  hCss: number
) {
  ctx.save();
  ctx.strokeStyle = "#B5532F";
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.fillStyle = "rgba(181, 83, 47, 0.08)";
  const x = rect.x * wCss;
  const y = rect.y * hCss;
  const w = rect.w * wCss;
  const h = rect.h * hCss;
  if (typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
  }
  ctx.restore();
}

const CROP_MAX_WIDTH = 1024; // cap exported PNG width (aspect preserved)

/**
 * Render ONLY the white background + finalized strokes (no dashed selection
 * rectangle, no remote drafts) onto an offscreen canvas, cropped to `rect`
 * with the PNG width capped at CROP_MAX_WIDTH px. Returns a PNG data URL
 * (or null if the canvas/crop is unusable).
 */
function cropSelectionToDataUrl(
  canvas: HTMLCanvasElement,
  strokes: Stroke[],
  rect: NormalizedRect
): string | null {
  const wCss = canvas.clientWidth;
  const hCss = canvas.clientHeight;
  if (wCss === 0 || hCss === 0) return null;

  // Crop size in device pixels (the canvas backing store resolution).
  const cropW = rect.w * canvas.width;
  const cropH = rect.h * canvas.height;
  if (cropW < 1 || cropH < 1) return null;

  const scale = Math.min(1, CROP_MAX_WIDTH / cropW);
  const outW = Math.max(1, Math.round(cropW * scale));
  const outH = Math.max(1, Math.round(cropH * scale));

  const off = document.createElement("canvas");
  off.width = outW;
  off.height = outH;
  const ctx = off.getContext("2d");
  if (!ctx) return null;

  // Opaque white background (eraser strokes are white too).
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, outW, outH);

  // Transform so drawStroke's (x*wCss, y*hCss) output maps the crop region
  // [rect.x*wCss .. (rect.x+rect.w)*wCss] onto [0..outW] (same for y).
  // Line widths scale proportionally with the same factor.
  const sx = outW / (rect.w * wCss);
  const sy = outH / (rect.h * hCss);
  ctx.setTransform(sx, 0, 0, sy, -rect.x * wCss * sx, -rect.y * hCss * sy);
  for (const s of strokes) drawStroke(ctx, s, wCss, hCss, true);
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
    rect: NormalizedRect | null,
    cropDataUrl?: string | null
  ) => void;
  /** Rect currently being AI-checked; shows a non-blocking "Checking..." badge. */
  checkingRect?: NormalizedRect | null;
  /** Rendered inside the board's `relative` overlay: rings + floating
      NoteBoxes share the exact same % coordinate space as the canvas. */
  children?: React.ReactNode;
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

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Drawing data lives in refs (not state) so drawing never triggers re-renders.
  const strokesRef = useRef<Stroke[]>(applyOps(initialOps));
  const redoStackRef = useRef<Stroke[]>([]);
  const remoteDraftsRef = useRef<Map<string, Stroke>>(new Map());
  const currentStrokeRef = useRef<Stroke | null>(null);
  const dragStartRef = useRef<[number, number] | null>(null);
  const dragRectRef = useRef<NormalizedRect | null>(null);
  const selectionRef = useRef<NormalizedRect | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const pendingStrokeIdsRef = useRef<Set<string>>(new Set());
  const subscribedOnceRef = useRef(false);
  const lastProgressAtRef = useRef(0);
  const persistErrorTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  const [tool, setTool] = useState<Tool>("pen");
  const [penColor, setPenColor] = useState<string>(PEN_COLORS[0]);
  const [penWidth, setPenWidth] = useState<number>(PEN_WIDTHS.thin);
  const [locked, setLocked] = useState<boolean>(initialLocked);
  const [selection, setSelection] = useState<NormalizedRect | null>(null);
  const [persistError, setPersistError] = useState<string | null>(null);
  const [canUndo, setCanUndo] = useState<boolean>(() =>
    strokesRef.current.some((s) => s.authorId === userId)
  );
  const [canRedo, setCanRedo] = useState<boolean>(false);

  const syncUndoRedoState = useCallback(() => {
    setCanUndo(strokesRef.current.some((s) => s.authorId === userId));
    setCanRedo(redoStackRef.current.length > 0);
  }, [userId]);

  // ---------- drawing ----------

  const drawAll = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const wCss = canvas.clientWidth;
    const hCss = canvas.clientHeight;
    if (wCss === 0 || hCss === 0) return;
    // DPR scaling: phone and laptop show identical drawings without distortion.
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(wCss * dpr);
    const targetH = Math.round(hCss * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Transparent canvas so the warm cream dotted background shows through
    // and destination-out eraser never paints white streaks.
    ctx.clearRect(0, 0, wCss, hCss);
    for (const s of strokesRef.current) drawStroke(ctx, s, wCss, hCss);
    for (const s of remoteDraftsRef.current.values()) {
      drawStroke(ctx, s, wCss, hCss);
    }
    const current = currentStrokeRef.current;
    if (current) drawStroke(ctx, current, wCss, hCss);
    const rect = dragRectRef.current ?? selectionRef.current;
    if (rect) drawSelection(ctx, rect, wCss, hCss);
  }, []);

  // Initial draw + resize handling.
  useEffect(() => {
    drawAll();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => drawAll());
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [drawAll]);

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
    // Race guard: preserve only genuinely in-flight local strokes (new or redone)
    // that haven't finished persisting yet (so a tutor Clear while away clears).
    const preserved = strokesRef.current.filter(
      (s) =>
        pendingStrokeIdsRef.current.has(s.id) &&
        !reloaded.some((n) => n.id === s.id)
    );
    strokesRef.current = [...reloaded, ...preserved];
    syncUndoRedoState();
    drawAll();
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
  }, [roomId, supabase, drawAll, syncUndoRedoState]);

  // Latest-callback refs so reloadBoard / the channel effect stay stable
  // across parent re-renders (and don't resubscribe the channel).
  const onChannelReconnectRef = useRef(onChannelReconnect);
  useEffect(() => {
    onChannelReconnectRef.current = onChannelReconnect;
  }, [onChannelReconnect]);

  // ---------- realtime channel ----------

  // Latest-callback refs for shared-note events (kept out of the channel
  // effect's deps so it never resubscribes on parent re-renders).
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
        drawAll();
      })
      .on("broadcast", { event: "stroke_end" }, (msg) => {
        const stroke = msg.payload?.stroke;
        if (!isStroke(stroke)) return;
        remoteDraftsRef.current.delete(stroke.id);
        // Append only if not already present (no duplicates).
        if (!strokesRef.current.some((s) => s.id === stroke.id)) {
          strokesRef.current = [...strokesRef.current, stroke];
        }
        drawAll();
      })
      .on("broadcast", { event: "undo" }, (msg) => {
        const strokeId = msg.payload?.strokeId;
        if (typeof strokeId !== "string") return;
        strokesRef.current = strokesRef.current.filter(
          (s) => s.id !== strokeId
        );
        drawAll();
      })
      .on("broadcast", { event: "clear" }, () => {
        strokesRef.current = [];
        redoStackRef.current = [];
        remoteDraftsRef.current.clear();
        syncUndoRedoState();
        drawAll();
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
          // First subscribe: board was loaded server-side via initialOps.
          // Re-subscribe (reconnect): resync everything from the DB.
          if (subscribedOnceRef.current) {
            void reloadBoard();
          } else {
            subscribedOnceRef.current = true;
          }
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.error("Board: realtime channel error", status);
        }
      });

    // Expose shared-note broadcasting to the parent (tutor only usage, but
    // the channel is the single broadcast owner).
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
    // registerChannelActions is a stable parent callback (stored in a ref
    // there); excluded from deps to avoid channel resubscription churn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, supabase, drawAll, reloadBoard]);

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

  function getPos(e: React.PointerEvent<HTMLCanvasElement>): [number, number] {
    const canvas = canvasRef.current;
    if (!canvas) return [0, 0];
    const rect = canvas.getBoundingClientRect();
    const x = rect.width === 0 ? 0 : (e.clientX - rect.left) / rect.width;
    const y = rect.height === 0 ? 0 : (e.clientY - rect.top) / rect.height;
    return [
      Math.min(1, Math.max(0, x)),
      Math.min(1, Math.max(0, y)),
    ];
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
    drawAll();
  }

  function finishSelectionDrag() {
    const rect = dragRectRef.current;
    dragStartRef.current = null;
    dragRectRef.current = null;
    if (rect && Math.max(rect.w, rect.h) >= MIN_SELECTION_SIZE) {
      selectionRef.current = rect;
      setSelection(rect);
      // Crop from the finalized strokes only (no selection rectangle).
      const canvas = canvasRef.current;
      const cropDataUrl = canvas
        ? cropSelectionToDataUrl(canvas, strokesRef.current, rect)
        : null;
      onReviewSelect?.(rect, cropDataUrl);
    }
    drawAll();
  }

  function finishStroke(stroke: Stroke) {
    currentStrokeRef.current = null;
    if (strokesRef.current.some((s) => s.id === stroke.id)) return;
    strokesRef.current = [...strokesRef.current, stroke];
    redoStackRef.current = [];
    syncUndoRedoState();
    drawAll();
    channelRef.current?.send({
      type: "broadcast",
      event: "stroke_end",
      payload: { stroke },
    });
    void persistOp({ type: "stroke", stroke });
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (isTutor && tool === "select") {
      canvas.setPointerCapture(e.pointerId);
      // Starting a new drag dismisses any previous selection.
      if (selectionRef.current) {
        selectionRef.current = null;
        setSelection(null);
        onReviewSelect?.(null);
      }
      const pos = getPos(e);
      dragStartRef.current = pos;
      dragRectRef.current = { x: pos[0], y: pos[1], w: 0, h: 0 };
      drawAll();
      return;
    }

    // Locked board: only the tutor can draw.
    if (locked && !isTutor) return;

    canvas.setPointerCapture(e.pointerId);
    const pos = getPos(e);
    currentStrokeRef.current = {
      id: newId(),
      authorId: userId,
      tool: tool === "eraser" ? "eraser" : "pen",
      color: tool === "eraser" ? ERASER_COLOR : penColor,
      width: tool === "eraser" ? ERASER_WIDTH : penWidth,
      points: [pos],
    };
    drawAll();
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const pos = getPos(e);

    if (dragStartRef.current && dragRectRef.current) {
      const start = dragStartRef.current;
      dragRectRef.current = {
        x: Math.min(start[0], pos[0]),
        y: Math.min(start[1], pos[1]),
        w: Math.abs(pos[0] - start[0]),
        h: Math.abs(pos[1] - start[1]),
      };
      drawAll();
      return;
    }

    const stroke = currentStrokeRef.current;
    if (!stroke) return;
    const last = stroke.points[stroke.points.length - 1];
    // Drop sub-pixel jitter so stroke payloads stay small.
    if (Math.abs(pos[0] - last[0]) < 0.0015 && Math.abs(pos[1] - last[1]) < 0.0015) {
      return;
    }
    stroke.points.push(pos);
    drawAll();
    maybeBroadcastProgress(stroke);
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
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
    void e;
    finishStroke(stroke);
  }

  function handlePointerCancel() {
    // Abort whatever was in progress (stroke or selection drag).
    currentStrokeRef.current = null;
    dragStartRef.current = null;
    dragRectRef.current = null;
    drawAll();
  }

  // ---------- toolbar actions ----------

  const handleUndo = useCallback(async () => {
    if (locked && !isTutor) return;
    // Undo the current user's last non-undone stroke.
    // (strokesRef only contains non-undone strokes: undo ops remove them.)
    for (let i = strokesRef.current.length - 1; i >= 0; i--) {
      const stroke = strokesRef.current[i];
      if (stroke.authorId !== userId) continue;
      strokesRef.current = strokesRef.current.filter((s) => s.id !== stroke.id);
      redoStackRef.current.push(stroke);
      syncUndoRedoState();
      drawAll();
      channelRef.current?.send({
        type: "broadcast",
        event: "undo",
        payload: { strokeId: stroke.id },
      });
      await persistOp({ type: "undo", strokeId: stroke.id });
      return;
    }
  }, [locked, isTutor, userId, syncUndoRedoState, drawAll, persistOp]);

  const handleRedo = useCallback(async () => {
    if (locked && !isTutor) return;
    const stroke = redoStackRef.current.pop();
    if (!stroke) return;
    if (!strokesRef.current.some((s) => s.id === stroke.id)) {
      strokesRef.current = [...strokesRef.current, stroke];
    }
    syncUndoRedoState();
    drawAll();
    channelRef.current?.send({
      type: "broadcast",
      event: "stroke_end",
      payload: { stroke },
    });
    await persistOp({ type: "stroke", stroke });
  }, [locked, isTutor, syncUndoRedoState, drawAll, persistOp]);

  // Keyboard shortcuts: Escape dismisses selection; Ctrl/Cmd+Z undo; Ctrl+Y / Cmd+Shift+Z redo.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isEditingText =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (e.key === "Escape" && isTutor) {
        dismissSelection();
        return;
      }
      if (isEditingText) return;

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
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTutor, handleUndo, handleRedo, onReviewSelect, drawAll]);

  async function handleClear() {
    strokesRef.current = [];
    redoStackRef.current = [];
    remoteDraftsRef.current.clear();
    currentStrokeRef.current = null;
    syncUndoRedoState();
    drawAll();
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

  return (
    <div className="room-dotted-bg relative flex h-full w-full items-center justify-center overflow-hidden select-none">
      {/* Phase A: centred 16:10 board scaled to fit the viewport, with the warm
          dotted background filling the entire screen. */}
      <div
        className="board-overlay relative rounded-2xl border border-[#EADFD3]/70"
        style={{
          width: "min(100vw, calc(100dvh * 1.6))",
          height: "min(100dvh, calc(100vw / 1.6))",
        }}
      >
        <canvas
          ref={canvasRef}
          className="absolute inset-0 h-full w-full touch-none"
          style={{ cursor: tool === "select" ? "crosshair" : "default" }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onContextMenu={(e) => e.preventDefault()}
        />
        {/* Non-blocking "Checking..." badge: HTML overlay, canvas stays fully
            usable (pointer-events-none, no re-render of canvas content). */}
        {checkingRect && (
          <div
            className={`pointer-events-none absolute z-10 rounded-full bg-[#B5532F] px-2.5 py-1 text-xs font-bold text-white shadow-sm ${
              checkingRect.y > 0.08 ? "-translate-y-full" : ""
            }`}
            style={{
              left: `${Math.min(85, Math.max(0, checkingRect.x * 100))}%`,
              top: `${Math.min(100, Math.max(0, checkingRect.y * 100))}%`,
            }}
          >
            Checking...
          </div>
        )}
        {/* Note overlay (rings + floating NoteBoxes): rendered above the canvas
            in the same % coordinate space. pointer-events-none so untouched
            areas pass through to the canvas; NoteBoxes opt back in. */}
        <div className="pointer-events-none absolute inset-0 z-10">
          {children}
        </div>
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
            onClick={() => setTool("pen")}
          >
            Pen
          </button>
          <button
            type="button"
            className={toolBtnClass(tool === "eraser")}
            onClick={() => setTool("eraser")}
          >
            Eraser
          </button>
          <button
            type="button"
            disabled
            title="Available in infinite canvas (Phase B)"
            className="cursor-not-allowed rounded-xl px-3 py-1.5 text-xs font-bold text-[#B3A496]"
          >
            Hand
          </button>
          {isTutor && (
            <button
              type="button"
              className={`rounded-xl px-3.5 py-1.5 text-xs font-bold text-white shadow-xs transition-colors ${
                tool === "select"
                  ? "bg-[#9E4524] ring-2 ring-[#B5532F]/35"
                  : "bg-[#B5532F] hover:bg-[#9E4524]"
              }`}
              onClick={() => setTool("select")}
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

        {/* Bottom-left: Zoom controls (inactive until Phase B) */}
        <div
          className="floating-panel pointer-events-auto absolute bottom-4 left-4 flex items-center gap-1 rounded-2xl px-2.5 py-1.5 text-xs"
          title="Zoom & Fit to content available in Phase B"
        >
          <button
            type="button"
            disabled
            aria-label="Zoom out"
            className="cursor-not-allowed rounded-lg px-2 py-1 font-bold text-[#B3A496]"
          >
            −
          </button>
          <span className="min-w-[42px] text-center font-bold text-[#8A7766]">
            100%
          </span>
          <button
            type="button"
            disabled
            aria-label="Zoom in"
            className="cursor-not-allowed rounded-lg px-2 py-1 font-bold text-[#B3A496]"
          >
            +
          </button>
          <div className="mx-1 h-4 w-px bg-[#EADFD3]" />
          <button
            type="button"
            disabled
            className="cursor-not-allowed rounded-lg px-2 py-1 font-bold text-[#B3A496]"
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
