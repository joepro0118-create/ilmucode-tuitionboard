"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export default function JoinRoomButton({
  roomId,
  studentId,
}: {
  roomId: string;
  studentId: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  async function handleJoin() {
    setError(null);
    setJoining(true);
    const supabase = createClient();
    // upsert: joining twice (or a race with another tab) must not error.
    const { error: upsertError } = await supabase
      .from("room_members")
      .upsert(
        { room_id: roomId, student_id: studentId },
        { onConflict: "room_id,student_id", ignoreDuplicates: true }
      );
    if (upsertError) {
      setError(upsertError.message);
      setJoining(false);
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={handleJoin}
        disabled={joining}
        className="border bg-black p-2 text-white"
      >
        {joining ? "Joining..." : "Join room"}
      </button>
      {error && <p className="text-red-600">{error}</p>}
    </div>
  );
}
