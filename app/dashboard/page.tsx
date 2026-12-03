import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import LogoutButton from "@/components/LogoutButton";
import NewRoomForm from "@/components/NewRoomForm";

export default async function DashboardPage() {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("name, email, role")
    .eq("id", user.id)
    .maybeSingle();

  if (!profile) {
    redirect("/onboarding");
  }
  if (profile.role !== "tutor") {
    redirect("/vault");
  }

  const { data: rooms } = await supabase
    .from("rooms")
    .select("id, subject, form, chapter, locked, created_at")
    .eq("tutor_id", user.id)
    .order("created_at", { ascending: false });

  return (
    <main className="p-4">
      <h1 className="mb-4 text-xl font-bold">Tutor Dashboard</h1>
      <p className="mb-4 text-sm">
        {profile.name} · {profile.email} · <LogoutButton />
      </p>

      <section className="mb-8">
        <h2 className="mb-2 font-bold">Start a new room</h2>
        <NewRoomForm />
      </section>

      <section>
        <h2 className="mb-2 font-bold">Your rooms</h2>
        {rooms && rooms.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {rooms.map((room) => (
              <li key={room.id} className="border p-2">
                <a href={`/room/${room.id}`} className="underline">
                  {room.subject} · Form {room.form} · {room.chapter}
                </a>
                <span className="ml-2 text-sm">
                  {new Date(room.created_at).toLocaleString()}
                  {room.locked ? " · locked" : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">No rooms yet.</p>
        )}
      </section>
    </main>
  );
}
