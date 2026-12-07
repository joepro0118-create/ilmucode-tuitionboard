import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import AppHeader from "@/components/AppHeader";
import CopyLinkButton from "@/components/CopyLinkButton";
import NewRoomForm from "@/components/NewRoomForm";

const SUBJECT_CHIP_CLASS: Record<string, string> = {
  Chemistry: "bg-[#E8F1E9] text-[#2F6B43]",
  Physics: "bg-[#E4EDF8] text-[#25557F]",
  Biology: "bg-[#F6E3D8] text-[#8F3D1E]",
};

function formatRoomTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

export default async function DashboardPage() {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const [{ data: profile }, { data: rooms }] = await Promise.all([
    supabase
      .from("profiles")
      .select("name, email, role")
      .eq("id", user.id)
      .maybeSingle(),
    supabase
      .from("rooms")
      .select("id, subject, form, chapter, locked, created_at")
      .eq("tutor_id", user.id)
      .order("created_at", { ascending: false }),
  ]);

  if (!profile) {
    redirect("/onboarding");
  }
  if (profile.role !== "tutor") {
    redirect("/vault");
  }

  return (
    <main className="min-h-screen bg-[#FBF6EF] text-[#3A2F2A]">
      <div className="mx-auto max-w-6xl px-5 py-6 sm:px-6">
        <AppHeader userName={profile.name} roleLabel="Tutor" />

        <div className="mb-7">
          <h1 className="text-3xl font-extrabold tracking-tight text-[#3A2F2A]">
            Your rooms
          </h1>
          <p className="mt-1 text-sm font-medium text-[#7A6A5E]">
            Start a room, send the link to your student, and teach on the board.
          </p>
        </div>

        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[360px_1fr]">
          {/* Left column: Start a new room */}
          <section className="card p-6">
            <h2 className="mb-4 text-base font-extrabold text-[#3A2F2A]">
              Start a new room
            </h2>
            <NewRoomForm />
          </section>

          {/* Right column: Room list */}
          <section>
            {rooms && rooms.length > 0 ? (
              <ul className="flex flex-col gap-4">
                {rooms.map((room) => (
                  <li
                    key={room.id}
                    className="card flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`chip ${
                            SUBJECT_CHIP_CLASS[room.subject] ??
                            "bg-[#EFE7DD] text-[#7A6A5E]"
                          }`}
                        >
                          {room.subject}
                        </span>
                        <span className="chip bg-[#EFE7DD] text-[#7A6A5E]">
                          Form {room.form}
                        </span>
                        {room.locked && (
                          <span className="chip bg-[#EFE7DD] text-[#7A6A5E]">
                            Locked
                          </span>
                        )}
                      </div>
                      <h3 className="mt-2.5 truncate text-base font-extrabold text-[#3A2F2A]">
                        {room.chapter}
                      </h3>
                      <p className="mt-0.5 text-xs font-medium text-[#7A6A5E]">
                        {formatRoomTime(room.created_at)}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2.5">
                      <CopyLinkButton
                        roomId={room.id}
                        variant="floating"
                        label="Copy link"
                      />
                      <Link
                        href={`/room/${room.id}`}
                        className="btn btn-primary px-4 py-2 text-xs"
                      >
                        Open
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="card p-8 text-center">
                <p className="text-sm font-medium text-[#7A6A5E]">
                  No rooms yet. Start one on the left.
                </p>
              </div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
