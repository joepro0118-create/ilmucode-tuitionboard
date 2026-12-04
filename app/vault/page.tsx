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
    <main className="p-4">
      <div className="mb-2 flex items-center justify-between gap-2 text-sm">
        <span className="truncate">
          {profile.name} ({profile.email})
        </span>
        <LogoutButton />
      </div>
      <h1 className="mb-4 text-xl font-bold">Mistake Vault</h1>
      <VaultClient initialCards={cards} />
    </main>
  );
}
