"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { BrandMark } from "@/components/AppHeader";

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
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#FBF6EF] p-4 text-sm font-medium text-[#7A6A5E]">
        Loading...
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#FBF6EF] px-5 py-10 text-[#3A2F2A]">
      <div className="card w-full max-w-[480px] p-7 sm:p-8">
        <BrandMark />

        <h1 className="mt-6 text-2xl font-extrabold tracking-tight text-[#3A2F2A]">
          Welcome! Set up your profile
        </h1>
        <p className="mt-1.5 text-sm text-[#7A6A5E]">
          It takes one minute. We only keep your name and email.
        </p>

        <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="onboarding-name"
              className="text-xs font-bold text-[#3A2F2A]"
            >
              Your name
            </label>
            <input
              id="onboarding-name"
              type="text"
              placeholder="Your name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              className="input"
            />
            <p className="mt-0.5 text-xs font-medium text-[#7A6A5E]">
              Signed in as {email}
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-bold text-[#3A2F2A]">I am a…</span>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                aria-pressed={role === "tutor"}
                onClick={() => setRole("tutor")}
                className={`flex cursor-pointer flex-col items-start rounded-2xl p-4 text-left transition-all ${
                  role === "tutor"
                    ? "border-2 border-[#B5532F] bg-[#FBEBE2]"
                    : "border border-[#EADFD3] bg-[#FFFDF9] hover:border-[#D7C5B3]"
                }`}
              >
                <span className="text-sm font-extrabold text-[#3A2F2A]">
                  Tutor
                </span>
                <span className="mt-1 text-xs leading-relaxed text-[#7A6A5E]">
                  I teach and run the rooms.
                </span>
              </button>

              <button
                type="button"
                aria-pressed={role === "student"}
                onClick={() => setRole("student")}
                className={`flex cursor-pointer flex-col items-start rounded-2xl p-4 text-left transition-all ${
                  role === "student"
                    ? "border-2 border-[#B5532F] bg-[#FBEBE2]"
                    : "border border-[#EADFD3] bg-[#FFFDF9] hover:border-[#D7C5B3]"
                }`}
              >
                <span className="text-sm font-extrabold text-[#3A2F2A]">
                  Student
                </span>
                <span className="mt-1 text-xs leading-relaxed text-[#7A6A5E]">
                  I join rooms and revise in my Vault.
                </span>
              </button>
            </div>
          </div>

          {error && (
            <p className="rounded-xl border border-[#E08A7A] bg-[#FDECE8] px-3 py-2 text-xs font-medium text-[#A63320]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="btn btn-primary mt-1 w-full py-2.5"
          >
            {loading ? "Saving..." : "Continue"}
          </button>
        </form>
      </div>
    </main>
  );
}
