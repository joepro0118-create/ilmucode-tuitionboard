"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { BrandMark } from "@/components/AppHeader";

const HIGHLIGHTS = [
  "Shared live whiteboard",
  "Private AI check for the tutor",
  "Mistake Vault for revision",
];

function GoogleMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-[18px] w-[18px] shrink-0"
      aria-hidden="true"
    >
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 0 0 0 10.76l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

export default function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = searchParams.get("next");

  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const supabase = createClient();

    try {
      if (mode === "signup") {
        const safeNext =
          next && next.startsWith("/") && !next.startsWith("//") ? next : null;
        const emailRedirectTo = `${window.location.origin}/auth/callback${
          safeNext ? `?next=${encodeURIComponent(safeNext)}` : ""
        }`;
        const { error } = await supabase.auth.signUp({
          email,
          password,
          options: { data: { name }, emailRedirectTo },
        });
        if (error) throw error;
        // signUp with email confirmation disabled lands a session immediately;
        // otherwise the user confirms by email then logs in.
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (user) {
          router.push(safeNext || "/onboarding");
          router.refresh();
          return;
        }
        setMode("signin");
        setError("Check your email to confirm your account, then sign in.");
      } else {
        const safeNext =
          next && next.startsWith("/") && !next.startsWith("//") ? next : null;
        const { error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (error) throw error;
        router.push(safeNext || "/");
        router.refresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogleLogin() {
    setError(null);
    setLoading(true);
    const supabase = createClient();
    const safeNext =
      next && next.startsWith("/") && !next.startsWith("//") ? next : null;
    const redirectTo = `${window.location.origin}/auth/callback${
      safeNext ? `?next=${encodeURIComponent(safeNext)}` : ""
    }`;

    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo },
    });

    if (error) {
      setError(error.message);
      setLoading(false);
    }
  }

  return (
    <main className="grid min-h-screen w-full grid-cols-1 bg-[#FBF6EF] text-[#3A2F2A] md:grid-cols-[1.08fr_1fr]">
      {/* Left branding column (hidden on mobile) */}
      <section className="hidden flex-col justify-center bg-[#F6EBDD] px-12 py-12 md:flex lg:px-20">
        <div className="mx-auto w-full max-w-md">
          <BrandMark />
          <h1 className="mt-7 text-4xl font-extrabold leading-tight tracking-tight text-[#3A2F2A]">
            One board for live tuition.
          </h1>
          <p className="mt-3.5 text-[15px] leading-relaxed text-[#7A6A5E]">
            Teach together, get an AI second opinion, and keep every mistake for
            revision.
          </p>
          <ol className="mt-8 flex flex-col gap-3.5">
            {HIGHLIGHTS.map((item, idx) => (
              <li key={item} className="flex items-center gap-3.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#EADFD3] bg-[#FFFDF9] text-xs font-extrabold text-[#B5532F] shadow-2xs">
                  {idx + 1}
                </span>
                <span className="text-sm font-bold text-[#3A2F2A]">{item}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Right auth card column */}
      <section className="flex flex-col items-center justify-center px-5 py-10 sm:px-8">
        <div className="mb-6 md:hidden">
          <BrandMark />
        </div>

        <div className="card w-full max-w-[420px] p-7 sm:p-8">
          <h2 className="mb-5 text-2xl font-extrabold tracking-tight text-[#3A2F2A]">
            {mode === "signin" ? "Welcome back" : "Create your account"}
          </h2>

          <button
            type="button"
            onClick={handleGoogleLogin}
            disabled={loading}
            className="btn btn-secondary w-full py-2.5"
          >
            <GoogleMark />
            <span>Continue with Google</span>
          </button>

          <div className="my-5 flex items-center gap-3">
            <div className="h-px flex-1 bg-[#EADFD3]" />
            <span className="text-xs font-semibold text-[#7A6A5E]">or</span>
            <div className="h-px flex-1 bg-[#EADFD3]" />
          </div>

          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            {mode === "signup" && (
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-bold text-[#3A2F2A]">Name</span>
                <input
                  type="text"
                  placeholder="Your name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  className="input"
                />
              </label>
            )}

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-bold text-[#3A2F2A]">Email</span>
              <input
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="input"
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-bold text-[#3A2F2A]">Password</span>
              <input
                type="password"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={6}
                className="input"
              />
            </label>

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
              {loading
                ? "Please wait..."
                : mode === "signin"
                  ? "Sign in"
                  : "Sign up"}
            </button>
          </form>

          <p className="mt-5 text-center text-xs font-medium text-[#7A6A5E]">
            {mode === "signin" ? "No account? " : "Already have an account? "}
            <button
              type="button"
              onClick={() => {
                setMode(mode === "signin" ? "signup" : "signin");
                setError(null);
              }}
              className="cursor-pointer font-bold text-[#B5532F] underline underline-offset-2 hover:text-[#9C4526]"
            >
              {mode === "signin" ? "Sign up" : "Sign in"}
            </button>
          </p>
        </div>
      </section>
    </main>
  );
}
