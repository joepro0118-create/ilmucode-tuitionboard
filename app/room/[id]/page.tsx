import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import LogoutButton from "@/components/LogoutButton";
import CopyLinkButton from "@/components/CopyLinkButton";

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
  if (isOwnerTutor) {
    const { count } = await supabase
      .from("room_members")
      .select("student_id", { count: "exact", head: true })
      .eq("room_id", room.id);
    studentCount = count ?? 0;
  }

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

      {/* Whiteboard (Step 3) will be mounted here. */}
      <div className="flex h-64 items-center justify-center border">
        Whiteboard placeholder
      </div>
    </main>
  );
}
