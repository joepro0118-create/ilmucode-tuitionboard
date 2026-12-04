import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import LogoutButton from "@/components/LogoutButton";
import VaultClient from "@/components/VaultClient";
import type { VaultCard } from "@/components/VaultClient";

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

  // Students can only SELECT their own cards (vault_cards_select_own_student).
  const { data: cardRows } = await supabase
    .from("vault_cards")
    .select(
      "id, room_id, subject, chapter, mistake_type, image_url, note, status, created_at"
    )
    .eq("student_id", user.id)
    .order("created_at", { ascending: false });

  // Signed URLs are short-lived (1 hour) so crops are never publicly
  // accessible. RLS on storage.objects only lets the owning student read them.
  const cards: VaultCard[] = await Promise.all(
    (cardRows ?? []).map(async (row) => {
      let signedImageUrl: string | null = null;
      try {
        const { data, error } = await supabase.storage
          .from("vault-images")
          .createSignedUrl(row.image_url, 3600);
        if (!error && data?.signedUrl) {
          signedImageUrl = data.signedUrl;
        }
      } catch {
        // leave null; VaultClient shows a fallback message
      }
      return {
        id: row.id,
        room_id: row.room_id,
        subject: row.subject,
        chapter: row.chapter,
        mistake_type: row.mistake_type,
        image_url: row.image_url,
        signedImageUrl,
        note: row.note,
        status: row.status,
        created_at: row.created_at,
      };
    })
  );

  return (
    <main className="min-h-screen bg-[#FBF6EF] text-[#2D241E]">
      <div className="mx-auto max-w-6xl px-6 py-6">
        {/* Header bar */}
        <header className="mb-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#B5532F] text-sm font-extrabold text-white shadow-xs">
              T
            </span>
            <span className="text-base font-extrabold tracking-tight text-[#2D241E]">
              TuitionBoard
            </span>
          </div>

          <div className="flex items-center gap-3 text-sm">
            <span className="rounded-full bg-[#EFE7DD] px-2.5 py-0.5 text-xs font-bold text-[#6E5C4D]">
              Student
            </span>
            <span className="max-w-[180px] truncate font-bold text-[#2D241E]">
              {profile.name}
            </span>
            <LogoutButton className="rounded-xl px-2.5 py-1.5 text-xs font-bold text-[#5C4E43] transition-colors hover:bg-[#EFE7DD] hover:text-[#2D241E]" />
          </div>
        </header>

        {/* Page title */}
        <div className="mb-6">
          <h1 className="text-3xl font-extrabold tracking-tight text-[#2D241E]">
            Mistake Vault
          </h1>
          <p className="mt-1 text-sm font-medium text-[#7C6D60]">
            Every step your tutor saved, organised by chapter, ready to revise.
          </p>
        </div>

        <VaultClient initialCards={cards} />
      </div>
    </main>
  );
}
