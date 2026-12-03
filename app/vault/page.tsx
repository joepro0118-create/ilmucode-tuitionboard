import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import LogoutButton from "@/components/LogoutButton";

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

  return (
    <main className="p-4">
      <h1 className="mb-4 text-xl font-bold">Mistake Vault (placeholder)</h1>
      <ul className="mb-4">
        <li>Name: {profile.name}</li>
        <li>Email: {profile.email}</li>
        <li>Role: {profile.role}</li>
      </ul>
      <LogoutButton />
    </main>
  );
}
