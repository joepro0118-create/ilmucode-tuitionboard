import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import AppHeader from "@/components/AppHeader";
import VaultClient from "@/components/VaultClient";
import type { VaultCard } from "@/components/VaultClient";

const SUBJECT_CHIP_CLASS: Record<string, string> = {
  Chemistry: "bg-[#E8F1E9] text-[#2F6B43]",
  Physics: "bg-[#E4EDF8] text-[#25557F]",
  Biology: "bg-[#F6E3D8] text-[#8F3D1E]",
};

interface RecentRoom {
  id: string;
  subject: string;
  form: number;
  chapter: string;
  locked: boolean;
}

export default async function VaultPage() {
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
  if (profile.role !== "student") {
    redirect("/dashboard");
  }

  // Students can only SELECT their own cards and joined rooms.
  const [{ data: cardRows }, { data: memberRows }] = await Promise.all([
    supabase
      .from("vault_cards")
      .select(
        "id, room_id, subject, chapter, mistake_type, image_url, note, status, created_at"
      )
      .eq("student_id", user.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("room_members")
      .select("room_id, joined_at, rooms(id, subject, form, chapter, locked)")
      .eq("student_id", user.id)
      .order("joined_at", { ascending: false })
      .limit(6),
  ]);

  const recentRooms: RecentRoom[] = [];
  for (const row of memberRows ?? []) {
    const raw = (row as { rooms?: unknown }).rooms;
    const room = Array.isArray(raw) ? raw[0] : raw;
    if (
      room &&
      typeof room === "object" &&
      typeof (room as { id?: unknown }).id === "string"
    ) {
      const r = room as RecentRoom;
      recentRooms.push({
        id: r.id,
        subject: r.subject,
        form: r.form,
        chapter: r.chapter,
        locked: Boolean(r.locked),
      });
    }
  }

  // Signed URLs are short-lived (1 hour) so crops are never publicly
  // accessible. RLS on storage.objects only lets the owning student read them.
  const rows = cardRows ?? [];
  const signedUrlByPath = new Map<string, string>();
  const uniquePaths = [
    ...new Set(rows.map((r) => r.image_url).filter(Boolean)),
  ];
  if (uniquePaths.length > 0) {
    try {
      const { data, error } = await supabase.storage
        .from("vault-images")
        .createSignedUrls(uniquePaths, 3600);
      if (!error && Array.isArray(data)) {
        for (const item of data) {
          if (item.path && item.signedUrl && !item.error) {
            signedUrlByPath.set(item.path, item.signedUrl);
          }
        }
      }
    } catch {
      // leave map empty; VaultClient shows a fallback message
    }
  }

  const cards: VaultCard[] = rows.map((row) => ({
    id: row.id,
    room_id: row.room_id,
    subject: row.subject,
    chapter: row.chapter,
    mistake_type: row.mistake_type,
    image_url: row.image_url,
    signedImageUrl: signedUrlByPath.get(row.image_url) ?? null,
    note: row.note,
    status: row.status,
    created_at: row.created_at,
  }));

  return (
    <main className="min-h-screen bg-[#FBF6EF] text-[#3A2F2A]">
      <div className="mx-auto max-w-6xl px-5 py-6 sm:px-6">
        <AppHeader userName={profile.name} roleLabel="Student" />

        {recentRooms.length > 0 && (
          <section className="mb-8">
            <h2 className="mb-3 text-xs font-extrabold tracking-wide text-[#7A6A5E] uppercase">
              Recent rooms
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {recentRooms.map((room) => (
                <div
                  key={room.id}
                  className="card flex items-center justify-between gap-3 p-4"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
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
                    </div>
                    <p className="mt-2 truncate text-sm font-extrabold text-[#3A2F2A]">
                      {room.chapter}
                    </p>
                  </div>
                  <Link
                    href={`/room/${room.id}`}
                    className="btn btn-secondary shrink-0 px-3.5 py-1.5 text-xs"
                  >
                    Open
                  </Link>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Page title */}
        <div className="mb-6">
          <h1 className="text-3xl font-extrabold tracking-tight text-[#3A2F2A]">
            Mistake Vault
          </h1>
          <p className="mt-1 text-sm font-medium text-[#7A6A5E]">
            Every step your tutor saved, organised by chapter, ready to revise.
          </p>
        </div>

        <VaultClient initialCards={cards} />
      </div>
    </main>
  );
}
