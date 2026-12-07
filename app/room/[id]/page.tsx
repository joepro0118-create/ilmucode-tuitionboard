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

  const [{ data: profile }, { data: room }] = await Promise.all([
    supabase
      .from("profiles")
      .select("name, role")
      .eq("id", user.id)
      .maybeSingle(),
    supabase
      .from("rooms")
      .select("id, tutor_id, subject, form, chapter, locked, created_at")
      .eq("id", id)
      .maybeSingle(),
  ]);

  if (!profile) {
    redirect(`/onboarding?next=/room/${id}`);
  }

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
  // Must run before shared_notes query so shared_notes_select_tutor_or_member RLS
  // succeeds on a student's first visit.
  if (profile.role === "student") {
    await supabase
      .from("room_members")
      .upsert(
        { room_id: room.id, student_id: user.id },
        { onConflict: "room_id,student_id", ignoreDuplicates: true }
      );
  }

  // Load joined students (tutor only), full board ops, and shared notes in parallel.
  const [memberRowsResult, { ops: initialOps }, { data: sharedNoteRows }] =
    await Promise.all([
      isOwnerTutor
        ? supabase
            .from("room_members")
            .select("student_id, joined_at, profiles(name)")
            .eq("room_id", room.id)
            .order("joined_at", { ascending: false })
        : Promise.resolve({ data: null }),
      fetchAllBoardOps(supabase, room.id),
      supabase
        .from("shared_notes")
        .select("data")
        .eq("room_id", room.id)
        .order("created_at", { ascending: true }),
    ]);

  const students: RoomStudent[] = isOwnerTutor
    ? (memberRowsResult.data ?? []).map((row) => ({
        studentId: row.student_id,
        name: (row.profiles as { name?: string } | null)?.name ?? "Student",
      }))
    : [];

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
