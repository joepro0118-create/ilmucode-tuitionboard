import { createClient } from "@/lib/supabase/server";
import RedirectWithLoading from "@/components/RedirectWithLoading";

export default async function Home() {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return <RedirectWithLoading to="/login" />;
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (!profile) {
    return <RedirectWithLoading to="/onboarding" />;
  }

  return (
    <RedirectWithLoading
      to={profile.role === "tutor" ? "/dashboard" : "/vault"}
    />
  );
}
