"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export default function OnboardingForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = searchParams.get("next");

  const [name, setName] = useState("");
  const [role, setRole] = useState<"tutor" | "student" | null>(null);
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Load the signed-in user's email once on mount.
  useEffect(() => {
    const supabase = createClient();
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (user) {
        setEmail(user.email ?? "");
        // Pre-fill with the name given at sign-up or Google OAuth, if any.
        const meta = (user.user_metadata ?? {}) as {
          full_name?: string;
          name?: string;
        };
        const prefill = meta.full_name || meta.name;
        if (prefill) setName(prefill);
      }
      setLoading(false);
    });
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!role) {
      setError("Pick a role to continue.");
      return;
    }
    setError(null);
    setLoading(true);
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      setError("Not signed in.");
      setLoading(false);
      return;
    }

    // Insert the profile (name, email, role only).
    const { error } = await supabase.from("profiles").insert({
      id: user.id,
      name,
      email,
      role,
    });
    if (error) {
      setError(error.message);
      setLoading(false);
      return;
    }

    const target = next || (role === "tutor" ? "/dashboard" : "/vault");
    router.push(target);
    router.refresh();
  }

  if (loading) {
    return <main className="p-4">Loading...</main>;
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col justify-center p-4">
      <h1 className="mb-4 text-xl font-bold">Welcome! Set up your profile</h1>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <input
          type="text"
          placeholder="Your name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          className="border p-2"
        />
        <p className="text-sm text-gray-500">Email: {email}</p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setRole("tutor")}
            className={`flex-1 border p-2 ${
              role === "tutor" ? "bg-black text-white" : ""
            }`}
          >
            I&apos;m a tutor
          </button>
          <button
            type="button"
            onClick={() => setRole("student")}
            className={`flex-1 border p-2 ${
              role === "student" ? "bg-black text-white" : ""
            }`}
          >
            I&apos;m a student
          </button>
        </div>
        <button type="submit" disabled={loading} className="border bg-black p-2 text-white">
          {loading ? "Saving..." : "Continue"}
        </button>
      </form>
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
    </main>
  );
}
