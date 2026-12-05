"use client";

// Tutor-side orchestration for the AI Review + Private Note Box (Step 5).
//
// PRIVACY RULE — AI review requests/results and private notes NEVER touch the
// `room:{id}` Realtime channel and are NEVER written to `shared_notes`. They
// exist only in the tutor's client state. Only when the tutor clicks
// "Share to student" is a SharedNote (id, rect, verdict, title, explanation,
// x, y — NO transcription) inserted into shared_notes and broadcast on
// `room:{id}` as `shared_note`.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Board from "@/components/Board";
import NoteBox from "@/components/NoteBox";
import type { ReviewResult } from "@/lib/ai"; // type-only import (server module)
import type { BoardOp, Camera, WorldRect } from "@/lib/board-types";
import { isSharedNote, normalizeSharedNote } from "@/lib/note-types";
import type { NoteItem, SharedNote } from "@/lib/note-types";
import { createClient } from "@/lib/supabase/client";
import type { RoomStudent } from "@/lib/note-types";

/** Default floating-note geometry (constant screen CSS px for w/h). */
const NOTE_W = 300;
const NOTE_H = 260;

/** Place the note near rect in world coordinates (prefer right, then left, then below). */
function notePositionForRect(
  rect: WorldRect,
  viewportRect?: WorldRect,
  zoom = 1
): { x: number; y: number } {
  const z = zoom > 0 ? zoom : 1;
  const noteW = NOTE_W / z;
  const gap = 24 / z;
  const pad = 12 / z;

  const rightX = rect.x + rect.w + gap;
  if (!viewportRect) {
    return { x: rightX, y: rect.y };
  }

  if (rightX + noteW <= viewportRect.x + viewportRect.w - pad) {
    return { x: rightX, y: rect.y };
  }

  const leftX = rect.x - noteW - gap;
  if (leftX >= viewportRect.x + pad) {
    return { x: leftX, y: rect.y };
  }

  const belowX = Math.max(
    viewportRect.x + pad,
    Math.min(rect.x, viewportRect.x + viewportRect.w - noteW - pad)
  );
  return { x: belowX, y: rect.y + rect.h + 16 / z };
}

export default function RoomWorkspace({
  roomId,
  userId,
  userName,
  isTutor,
  initialLocked,
  initialOps,
  initialSharedNotes,
  roomSubject,
  roomForm,
  roomChapter,
  initialStudents,
}: {
  roomId: string;
  userId: string;
  userName?: string;
  isTutor: boolean;
  initialLocked: boolean;
  initialOps: BoardOp[];
  initialSharedNotes: SharedNote[];
  roomSubject?: string;
  roomForm?: number;
  roomChapter?: string;
  initialStudents?: RoomStudent[];
}) {
  const supabase = useMemo(() => createClient(), []);

  // ---- Tutor-only review state (never broadcast, never persisted) ----
  const [selectedRect, setSelectedRect] = useState<WorldRect | null>(null);
  const [checking, setChecking] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [vaultNotice, setVaultNotice] = useState<string | null>(null);

  // Stale-response guard: only the newest selection's response is applied.
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const reviewNoticeTimerRef = useRef<number | null>(null);

  // ---- Tutor note state (private + shared) ----
  // Seeded from initialSharedNotes so the tutor also sees previously shared
  // notes on refresh. Private notes live ONLY here.
  const [notes, setNotes] = useState<NoteItem[]>(() =>
    initialSharedNotes.map(normalizeSharedNote).map((sn) => ({
      id: sn.id,
      rect: sn.rect,
      result: {
        transcription: "",
        verdict: sn.verdict,
        title: sn.title,
        explanation: sn.explanation,
      },
      x: sn.x,
      y: sn.y,
      w: NOTE_W,
      h: NOTE_H,
      minimized: false,
      shared: true,
    }))
  );
  const [sharingIds, setSharingIds] = useState<Set<string>>(new Set());

  // ---- Tutor Save-to-Vault state (Step 6) ----
  const [students, setStudents] = useState<RoomStudent[]>(
    initialStudents ?? []
  );
  const studentsRef = useRef<RoomStudent[]>(students);
  useEffect(() => {
    studentsRef.current = students;
  }, [students]);
  const [onlineStudents, setOnlineStudents] = useState<RoomStudent[]>([]);
  const [savingToVaultIds, setSavingToVaultIds] = useState<Set<string>>(
    new Set()
  );
  const [vaultSaveError, setVaultSaveError] = useState<string | null>(null);
  const [vaultErrorNoteId, setVaultErrorNoteId] = useState<string | null>(
    null
  );

  // ---- Student shared-note state ----
  const [sharedNotes, setSharedNotes] = useState<SharedNote[]>(() =>
    initialSharedNotes.map(normalizeSharedNote)
  );
  // Per-note local UI state so students can drag/minimise/resize without
  // affecting anyone else.
  const [studentUi, setStudentUi] = useState<
    Record<
      string,
      Partial<{ x: number; y: number; w: number; h: number; minimized: boolean }>
    >
  >({});

  // ---- Board channel actions (broadcast owned by Board) ----
  const channelActionsRef = useRef<{
    broadcastSharedNote: (note: SharedNote) => void;
    broadcastSharedNoteDelete: (noteId: string) => void;
  } | null>(null);
  const registerChannelActions = useCallback(
    (actions: {
      broadcastSharedNote: (note: SharedNote) => void;
      broadcastSharedNoteDelete: (noteId: string) => void;
    } | null) => {
      channelActionsRef.current = actions;
    },
    []
  );

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (reviewNoticeTimerRef.current !== null) {
        window.clearTimeout(reviewNoticeTimerRef.current);
      }
    };
  }, []);

  // ---------- review flow (tutor only) ----------

  const handleReviewSelect = useCallback(
    (
      rect: WorldRect | null,
      cropDataUrl?: string | null,
      viewportWorldRect?: WorldRect,
      zoom?: number
    ) => {
      if (reviewNoticeTimerRef.current !== null) {
        window.clearTimeout(reviewNoticeTimerRef.current);
        reviewNoticeTimerRef.current = null;
      }

      // Selection dismissed (Escape / Dismiss button / new drag start):
      // abort any in-flight request and clear tutor-only state.
      if (!rect) {
        requestSeqRef.current++;
        abortRef.current?.abort();
        abortRef.current = null;
        setChecking(false);
        setSelectedRect(null);
        setReviewError(null);
        setReviewNotice(null);
        return;
      }

      // No usable crop (e.g. blank or erased region): keep selection and inform tutor.
      if (!cropDataUrl) {
        requestSeqRef.current++;
        abortRef.current?.abort();
        abortRef.current = null;
        setChecking(false);
        setSelectedRect(rect);
        setReviewError(null);
        setReviewNotice(
          "No handwriting in that box — drag around a written step to review."
        );
        reviewNoticeTimerRef.current = window.setTimeout(() => {
          setReviewNotice(null);
          reviewNoticeTimerRef.current = null;
        }, 4000);
        return;
      }

      setSelectedRect(rect);

      // New review: invalidate any previous in-flight request.
      requestSeqRef.current++;
      abortRef.current?.abort();
      const seq = requestSeqRef.current;
      const controller = new AbortController();
      abortRef.current = controller;

      setChecking(true);
      setReviewError(null);
      setReviewNotice(null);

      // Extract raw base64 from the data URL (the API strips the prefix
      // server-side via toDataUrl, but keep the payload lean anyway).
      const commaIndex = cropDataUrl.indexOf(",");
      const imageBase64 =
        commaIndex >= 0 ? cropDataUrl.slice(commaIndex + 1) : cropDataUrl;

      fetch("/api/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId,
          imageBase64,
          mimeType: "image/png",
        }),
        signal: controller.signal,
      })
        .then(async (res) => {
          if (seq !== requestSeqRef.current) return; // stale
          if (!res.ok) {
            let detail = `Request failed (${res.status})`;
            try {
              const body = await res.json();
              if (body?.error) detail = body.error;
            } catch {
              // keep default detail
            }
            setReviewError(detail);
            return;
          }
          const result = (await res.json()) as ReviewResult;
          if (seq !== requestSeqRef.current) return; // stale
          // PRIVACY: the result goes ONLY into tutor client state as a new
          // private note — never broadcast, never persisted.
          const pos = notePositionForRect(rect, viewportWorldRect, zoom);
          const note: NoteItem = {
            id: crypto.randomUUID(),
            rect,
            cropDataUrl,
            result,
            x: pos.x,
            y: pos.y,
            w: NOTE_W,
            h: NOTE_H,
            minimized: false,
            shared: false,
          };
          setNotes((prev) => [...prev, note]);
        })
        .catch((err) => {
          if (seq !== requestSeqRef.current) return; // stale
          if (err instanceof DOMException && err.name === "AbortError") return;
          setReviewError("AI review could not be completed. Please try again.");
        })
        .finally(() => {
          if (seq === requestSeqRef.current) {
            abortRef.current = null;
            setChecking(false);
          }
        });
    },
    [roomId]
  );

  // ---------- shared note helpers (tutor only) ----------

  const buildSharedNote = (note: NoteItem): SharedNote => ({
    // PRIVACY RULE: ONLY these fields — no transcription, no cropDataUrl,
    // no mistake_type, no chapter_guess.
    v: 2,
    id: note.id,
    rect: note.rect,
    verdict: note.result.verdict,
    title: note.result.title,
    explanation: note.result.explanation,
    x: note.x,
    y: note.y,
  });

  const handleShare = useCallback(
    async (note: NoteItem) => {
      if (note.shared || sharingIds.has(note.id)) return;
      setSharingIds((prev) => new Set(prev).add(note.id));
      setShareError(null);
      const sharedNote = buildSharedNote(note);
      const { error } = await supabase.from("shared_notes").insert({
        id: sharedNote.id,
        room_id: roomId,
        data: sharedNote,
      });
      setSharingIds((prev) => {
        const next = new Set(prev);
        next.delete(note.id);
        return next;
      });
      if (error) {
        // Insert failed: keep the note private, do NOT broadcast.
        console.error("RoomWorkspace: failed to insert shared_notes", error);
        setShareError(
          "Couldn't share the note. It is still private — please try again."
        );
        return;
      }
      // Insert succeeded: mark shared and broadcast the SharedNote.
      setNotes((prev) =>
        prev.map((n) => (n.id === note.id ? { ...n, shared: true } : n))
      );
      channelActionsRef.current?.broadcastSharedNote(sharedNote);
    },
    [roomId, supabase, sharingIds]
  );

  const handleDismiss = useCallback(
    async (note: NoteItem) => {
      setNotes((prev) => prev.filter((n) => n.id !== note.id));
      if (note.shared) {
        const { error } = await supabase
          .from("shared_notes")
          .delete()
          .eq("id", note.id);
        if (error) {
          console.error(
            "RoomWorkspace: failed to delete shared_notes",
            error
          );
          setShareError("Couldn't remove the shared note for students.");
        } else {
          channelActionsRef.current?.broadcastSharedNoteDelete(note.id);
        }
      }
    },
    [supabase]
  );

  // ---------- Save to Vault (tutor only, Step 6) ----------

  const reloadStudents = useCallback(async () => {
    const { data: rows, error } = await supabase
      .from("room_members")
      .select("student_id, joined_at, profiles(name)")
      .eq("room_id", roomId)
      .order("joined_at", { ascending: false });
    if (error) {
      console.error("RoomWorkspace: failed to reload room_members", error);
      return;
    }
    const loaded: RoomStudent[] = (rows ?? []).map((row) => ({
      studentId: row.student_id,
      name: (row.profiles as { name?: string } | null)?.name ?? "Student",
    }));
    setStudents(loaded);
  }, [roomId, supabase]);

  /** Called when the tutor opens the Save-to-Vault bar. Reloads members if
   *  the list is empty so a student who joined after page load is found
   *  without needing a refresh. */
  const handleVaultOpen = useCallback(() => {
    if (isTutor) {
      void reloadStudents();
    }
  }, [isTutor, reloadStudents]);

  const handleConfirmSaveToVault = useCallback(
    async (
      note: NoteItem,
      payload: { studentId: string; chapter: string; noteText: string }
    ): Promise<boolean> => {
      if (!note.cropDataUrl) return false;
      setSavingToVaultIds((prev) => new Set(prev).add(note.id));
      setVaultSaveError(null);
      setVaultErrorNoteId(null);
      try {
        const commaIndex = note.cropDataUrl.indexOf(",");
        const imageBase64 =
          commaIndex >= 0
            ? note.cropDataUrl.slice(commaIndex + 1)
            : note.cropDataUrl;
        const res = await fetch("/api/vault", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomId,
            studentId: payload.studentId,
            imageBase64,
            mimeType: "image/png",
            note: payload.noteText,
            chapter: payload.chapter,
            mistake_type: note.result.mistake_type,
          }),
        });
        if (!res.ok) {
          let detail = `Request failed (${res.status})`;
          try {
            const body = await res.json();
            if (body?.error) detail = body.error;
          } catch {
            // keep default detail
          }
          setVaultSaveError(detail);
          setVaultErrorNoteId(note.id);
          return false;
        }
        // 201: mark the note as saved to prevent double-saving.
        setNotes((prev) =>
          prev.map((n) =>
            n.id === note.id ? { ...n, savedToVault: true } : n
          )
        );
        setVaultNotice("Saved to student's Mistake Vault");
        window.setTimeout(() => setVaultNotice(null), 4000);
        return true;
      } catch {
        setVaultSaveError(
          "Couldn't save to the Vault. Please check your connection and try again."
        );
        setVaultErrorNoteId(note.id);
        return false;
      } finally {
        setSavingToVaultIds((prev) => {
          const next = new Set(prev);
          next.delete(note.id);
          return next;
        });
      }
    },
    [roomId]
  );

  const handleLocalNoteChange = useCallback(
    (id: string, patch: Partial<Pick<NoteItem, "x" | "y" | "w" | "h" | "minimized">>) => {
      setNotes((prev) =>
        prev.map((n) => (n.id === id ? { ...n, ...patch } : n))
      );
    },
    []
  );

  // ---------- student shared note events ----------

  const handleSharedNote = useCallback((rawNote: SharedNote) => {
    const note = normalizeSharedNote(rawNote);
    setSharedNotes((prev) =>
      prev.some((n) => n.id === note.id) ? prev : [...prev, note]
    );
  }, []);

  const handleSharedNoteDelete = useCallback((noteId: string) => {
    setSharedNotes((prev) => prev.filter((n) => n.id !== noteId));
    setStudentUi((prev) => {
      if (!(noteId in prev)) return prev;
      const next = { ...prev };
      delete next[noteId];
      return next;
    });
  }, []);

  const handleStudentUiChange = useCallback(
    (
      id: string,
      patch: Partial<{ x: number; y: number; w: number; h: number; minimized: boolean }>
    ) => {
      setStudentUi((prev) => ({
        ...prev,
        [id]: {
          ...prev[id],
          ...patch,
        },
      }));
    },
    []
  );

  // ---------- reconnect / tab-visible reload ----------

  const reloadSharedNotes = useCallback(async () => {
    const { data: rows, error } = await supabase
      .from("shared_notes")
      .select("data")
      .eq("room_id", roomId)
      .order("created_at", { ascending: true });
    if (error) {
      console.error("RoomWorkspace: failed to reload shared_notes", error);
      return;
    }
    const loaded = (rows ?? [])
      .map((row) => row.data as unknown)
      .filter(isSharedNote)
      .map(normalizeSharedNote);
    if (isTutor) {
      // Merge: keep the tutor's local unshared private notes; shared notes
      // come from the DB (source of truth).
      setNotes((prev) => {
        const loadedIds = new Set(loaded.map((n) => n.id));
        const privates = prev.filter((n) => !n.shared && !loadedIds.has(n.id));
        return [
          ...privates,
          ...loaded.map<NoteItem>((sn) => {
            const existing = prev.find((n) => n.id === sn.id);
            return {
              id: sn.id,
              rect: sn.rect,
              result: existing?.result ?? {
                transcription: "",
                verdict: sn.verdict,
                title: sn.title,
                explanation: sn.explanation,
              },
              x: existing?.x ?? sn.x,
              y: existing?.y ?? sn.y,
              w: existing?.w ?? NOTE_W,
              h: existing?.h ?? NOTE_H,
              minimized: existing?.minimized ?? false,
              shared: true,
            };
          }),
        ];
      });
    } else {
      setSharedNotes(loaded);
    }
  }, [roomId, supabase, isTutor]);

  const handleChannelReconnect = useCallback(() => {
    void reloadSharedNotes();
    if (isTutor) void reloadStudents();
  }, [reloadSharedNotes, reloadStudents, isTutor]);

  const handlePresenceStudentsChange = useCallback(
    (present: RoomStudent[]) => {
      setOnlineStudents(present);
      if (!isTutor || present.length === 0) return;
      const known = new Set(studentsRef.current.map((s) => s.studentId));
      const additions = present.filter((s) => !known.has(s.studentId));
      if (additions.length === 0) return;
      setStudents((prev) => {
        const prevKnown = new Set(prev.map((s) => s.studentId));
        const nextAdditions = additions.filter(
          (s) => !prevKnown.has(s.studentId)
        );
        return nextAdditions.length > 0 ? [...nextAdditions, ...prev] : prev;
      });
      void reloadStudents();
    },
    [isTutor, reloadStudents]
  );

  // ---------- render ----------

  const studentNoteItems: NoteItem[] = sharedNotes.map((sn) => {
    const ui = studentUi[sn.id];
    return {
      id: sn.id,
      rect: sn.rect,
      result: {
        transcription: "",
        verdict: sn.verdict,
        title: sn.title,
        explanation: sn.explanation,
      },
      x: ui?.x ?? sn.x,
      y: ui?.y ?? sn.y,
      w: ui?.w ?? NOTE_W,
      h: ui?.h ?? NOTE_H,
      minimized: ui?.minimized ?? false,
      shared: true,
    };
  });

  const ringItems = isTutor ? notes : studentNoteItems;

  return (
    <div className="relative h-full w-full overflow-hidden">
      <Board
        roomId={roomId}
        userId={userId}
        userName={userName}
        isTutor={isTutor}
        initialLocked={initialLocked}
        initialOps={initialOps}
        roomSubject={roomSubject}
        roomForm={roomForm}
        roomChapter={roomChapter}
        studentCount={Math.max(students.length, onlineStudents.length)}
        onlineStudentCount={onlineStudents.length}
        onPresenceStudentsChange={handlePresenceStudentsChange}
        statusBanners={
          <>
            {reviewNotice && (
              <div className="pointer-events-auto rounded-xl border border-[#EBD6BE] bg-[#FDF2E6] px-3.5 py-2 text-xs font-semibold text-[#9A6338] shadow-sm">
                {reviewNotice}
              </div>
            )}
            {reviewError && (
              <div className="pointer-events-auto rounded-xl border border-[#E08A7A] bg-[#FDECE8] px-3.5 py-2 text-xs font-medium text-[#A63320] shadow-sm">
                {reviewError}
              </div>
            )}
            {shareError && (
              <div className="pointer-events-auto rounded-xl border border-[#E08A7A] bg-[#FDECE8] px-3.5 py-2 text-xs font-medium text-[#A63320] shadow-sm">
                {shareError}
              </div>
            )}
            {vaultNotice && (
              <div className="pointer-events-auto rounded-xl border border-[#B9D3BE] bg-[#E8F4EB] px-3.5 py-2 text-xs font-semibold text-[#2F6842] shadow-sm">
                {vaultNotice}
              </div>
            )}
            {vaultSaveError && (
              <div className="pointer-events-auto rounded-xl border border-[#E08A7A] bg-[#FDECE8] px-3.5 py-2 text-xs font-medium text-[#A63320] shadow-sm">
                {vaultSaveError}
              </div>
            )}
          </>
        }
        onReviewSelect={isTutor ? handleReviewSelect : undefined}
        checkingRect={isTutor && checking ? selectedRect : null}
        onSharedNote={isTutor ? undefined : handleSharedNote}
        onSharedNoteDelete={isTutor ? undefined : handleSharedNoteDelete}
        onChannelReconnect={handleChannelReconnect}
        registerChannelActions={
          isTutor ? registerChannelActions : undefined
        }
      >
        {(camera: Camera) => (
          <>
            {/* Rings layer: anchored in world coordinates and scaled with the
                camera transform so rings move/zoom in lockstep with strokes. */}
            <div
              className="pointer-events-none absolute left-0 top-0"
              style={{
                transform: `translate(${-camera.x * camera.zoom}px, ${-camera.y * camera.zoom}px) scale(${camera.zoom})`,
                transformOrigin: "0 0",
              }}
            >
              {ringItems.map((item) => (
                <button
                  key={`ring-${item.id}`}
                  type="button"
                  tabIndex={item.minimized ? 0 : -1}
                  aria-label={`Highlight: ${item.result.title}`}
                  className={`absolute z-10 ${
                    item.minimized
                      ? "pointer-events-auto cursor-pointer"
                      : "pointer-events-none"
                  } ${
                    item.shared
                      ? "border-[#7FA488] border-solid"
                      : "border-[#B5532F]/80 border-dashed"
                  }`}
                  style={{
                    left: item.rect.x,
                    top: item.rect.y,
                    width: item.rect.w,
                    height: item.rect.h,
                    borderWidth: Math.max(1, 2 / camera.zoom),
                    borderRadius: 12 / camera.zoom,
                    background: item.shared
                      ? "rgba(127, 164, 136, 0.10)"
                      : "rgba(181, 83, 47, 0.08)",
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isTutor) {
                      handleLocalNoteChange(item.id, { minimized: false });
                    } else {
                      handleStudentUiChange(item.id, { minimized: false });
                    }
                  }}
                />
              ))}
            </div>

            {/* Floating note boxes: constant screen size, anchored at
                worldToScreen(note.x, note.y, camera). */}
            {(isTutor ? notes : studentNoteItems).map((item) => (
              <NoteBox
                key={item.id}
                note={item}
                camera={camera}
                isTutor={isTutor}
                shared={item.shared}
                sharing={sharingIds.has(item.id)}
                onDismiss={handleDismiss}
                onShare={handleShare}
                onSaveToVault={handleVaultOpen}
                onLocalChange={
                  isTutor ? handleLocalNoteChange : handleStudentUiChange
                }
                roomSubject={isTutor ? roomSubject : undefined}
                roomForm={isTutor ? roomForm : undefined}
                roomChapter={isTutor ? roomChapter : undefined}
                students={isTutor ? students : undefined}
                savingToVault={savingToVaultIds.has(item.id)}
                saveToVaultError={
                  isTutor && vaultErrorNoteId === item.id ? vaultSaveError : null
                }
                onConfirmSaveToVault={
                  isTutor ? handleConfirmSaveToVault : undefined
                }
              />
            ))}
          </>
        )}
      </Board>
    </div>
  );
}
