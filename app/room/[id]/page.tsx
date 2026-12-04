import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import LogoutButton from "@/components/LogoutButton";
import CopyLinkButton from "@/components/CopyLinkButton";
import RoomWorkspace from "@/components/RoomWorkspace";
import { isBoardOp } from "@/lib/board-types";
import type { BoardOp } from "@/lib/board-types";
import { isSharedNote } from "@/lib/note-types";
import type { RoomStudent, SharedNote } from "@/lib/note-types";

export default async function RoomPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect(`/login?next=/room/${id}`);
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("name, role")
    .eq("id", user.id)
    .maybeSingle();

  if (!profile) {
    redirect(`/onboarding?next=/room/${id}`);
  }

  const { data: room } = await supabase
    .from("rooms")
    .select("id, tutor_id, subject, form, chapter, locked, created_at")
    .eq("id", id)
    .maybeSingle();

  if (!room) {
    notFound();
  }

  const isOwnerTutor = room.tutor_id === user.id;

  // Tutors can only view rooms they own.
  if (profile.role === "tutor" && !isOwnerTutor) {
    return (
      <main className="p-4">
        <h1 className="mb-2 text-xl font-bold">Access denied</h1>
        <p className="mb-4 text-sm">Tutors can only view their own rooms.</p>
        <Link href="/dashboard" className="underline">
          Back to dashboard
        </Link>
      </main>
    );
  }

  // One-tap join: automatically record student membership when opening /room/[id].
  // ignoreDuplicates: true uses ON CONFLICT DO NOTHING so INSERT-only RLS succeeds.
  if (profile.role === "student") {
    await supabase
      .from("room_members")
      .upsert(
        { room_id: room.id, student_id: user.id },
        { onConflict: "room_id,student_id", ignoreDuplicates: true }
      );
  }

  let studentCount = 0;
  let students: RoomStudent[] = [];
  if (isOwnerTutor) {
    // Joined students (most recent first) with profile names for the
    // Save-to-Vault selector. profiles(name) resolves via the
    // profiles_select_room_tutor RLS policy.
    const { data: memberRows } = await supabase
      .from("room_members")
      .select("student_id, joined_at, profiles(name)")
      .eq("room_id", room.id)
      .order("joined_at", { ascending: false });
    students = (memberRows ?? []).map((row) => ({
      studentId: row.student_id,
      name: (row.profiles as { name?: string } | null)?.name ?? "Student",
    }));
    studentCount = students.length;
  }

  // Load the full board for late joiners / refreshes (replayed client-side
  // via applyOps). Validate each row's data safely.
  const { data: strokeRows } = await supabase
    .from("board_strokes")
    .select("data")
    .eq("room_id", room.id)
    .order("created_at", { ascending: true });
  const initialOps: BoardOp[] = (strokeRows ?? [])
    .map((row) => (row.data ?? null) as unknown)
    .filter(isBoardOp);

  // Load previously shared notes (tutor and joined students can SELECT via
  // RLS; for students the room_members upsert above has already run so the
  // shared_notes_select_tutor_or_member policy succeeds on first visit).
  const { data: sharedNoteRows } = await supabase
    .from("shared_notes")
    .select("data")
    .eq("room_id", room.id)
    .order("created_at", { ascending: true });
  const initialSharedNotes: SharedNote[] = (sharedNoteRows ?? [])
    .map((row) => (row.data ?? null) as unknown)
    .filter(isSharedNote);

  return (
    <main className="p-4">
      <div className="mb-2 flex items-center justify-between gap-2 text-sm">
        <Link
          href={isOwnerTutor ? "/dashboard" : "/vault"}
          className="underline"
        >
          ← Back
        </Link>
        <LogoutButton />
      </div>

      <h1 className="mb-1 text-xl font-bold">
        {room.subject} · Form {room.form} · {room.chapter}
      </h1>
      <p className="mb-4 text-sm">
        {isOwnerTutor
          ? `Tutor view · ${studentCount} student${studentCount === 1 ? "" : "s"} joined`
          : "Student view · Joined"}
        {room.locked ? " · board locked" : ""}
      </p>

      {isOwnerTutor && <CopyLinkButton roomId={room.id} />}

      <RoomWorkspace
        roomId={room.id}
        userId={user.id}
        isTutor={isOwnerTutor}
        initialLocked={room.locked}
        initialOps={initialOps}
        initialSharedNotes={initialSharedNotes}
        roomSubject={room.subject}
        roomForm={room.form}
        roomChapter={room.chapter}
        initialStudents={students}
      />
    </main>
  );
}
