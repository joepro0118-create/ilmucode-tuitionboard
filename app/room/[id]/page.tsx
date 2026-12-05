import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import RoomWorkspace from "@/components/RoomWorkspace";
import { fetchAllBoardOps } from "@/lib/board-ops-db";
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
      <main className="flex min-h-screen items-center justify-center bg-[#FBF6EF] px-5 py-10 text-[#3A2F2A]">
        <div className="card w-full max-w-md p-7 text-center sm:p-8">
          <h1 className="text-xl font-extrabold tracking-tight text-[#3A2F2A]">
            Access denied
          </h1>
          <p className="mt-2 text-sm text-[#7A6A5E]">
            Tutors can only open rooms they created.
          </p>
          <Link href="/dashboard" className="btn btn-primary mt-6 w-full py-2.5">
            Back to dashboard
          </Link>
        </div>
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
  }

  // Load the full board for late joiners / refreshes (paginated past 1,000
  // rows, then replayed client-side via applyOps).
  const { ops: initialOps } = await fetchAllBoardOps(supabase, room.id);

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
    <main className="h-dvh w-screen overflow-hidden bg-[#FBF6EF]">
      <RoomWorkspace
        roomId={room.id}
        userId={user.id}
        userName={profile.name}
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
