"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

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
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col justify-center p-4">
      <h1 className="mb-4 text-xl font-bold">
        {mode === "signin" ? "Sign in" : "Sign up"}
      </h1>
      <button
        type="button"
        onClick={handleGoogleLogin}
        disabled={loading}
        className="mb-4 border p-2 font-medium"
      >
        Continue with Google
      </button>
      <p className="mb-4 text-center text-xs text-gray-500">or</p>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        {mode === "signup" && (
          <input
            type="text"
            placeholder="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="border p-2"
          />
        )}
        <input
          type="email"
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          className="border p-2"
        />
        <input
          type="password"
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={6}
          className="border p-2"
        />
        <button type="submit" disabled={loading} className="border bg-black p-2 text-white">
          {loading ? "Please wait..." : mode === "signin" ? "Sign in" : "Sign up"}
        </button>
      </form>
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      <button
        type="button"
        onClick={() => {
          setMode(mode === "signin" ? "signup" : "signin");
          setError(null);
        }}
        className="mt-4 text-sm underline"
      >
        {mode === "signin"
          ? "No account? Sign up"
          : "Already have an account? Sign in"}
      </button>
    </main>
  );
}
