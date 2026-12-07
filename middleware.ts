import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

const PROTECTED_PATHS = ["/dashboard", "/vault", "/onboarding", "/room"];

function safeNext(next: string | null): string | null {
  if (!next || !next.startsWith("/") || next.startsWith("//")) return null;
  return next;
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const { pathname, searchParams } = request.nextUrl;

  // Let auth callback exchange codes without redirect interference.
  if (pathname.startsWith("/auth/callback")) {
    return response;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  // Guard against missing env vars (e.g. during static build) — skip auth logic.
  if (!url || !anonKey) {
    return response;
  }

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(
        cookiesToSet: { name: string; value: string; options: CookieOptions }[]
      ) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value)
        );
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
      },
    },
  });

  // IMPORTANT: do not run code between createServerClient and supabase.auth.getUser()
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const next = safeNext(searchParams.get("next"));
  const isProtected = PROTECTED_PATHS.some(
    (p) => pathname === p || pathname.startsWith(p + "/")
  );

  // Unauthenticated user on / or a protected route -> /login
  if (!user) {
    if (pathname === "/") {
      return NextResponse.redirect(new URL("/login", request.url));
    }
    if (isProtected) {
      const loginUrl = new URL("/login", request.url);
      loginUrl.searchParams.set("next", next || pathname);
      return NextResponse.redirect(loginUrl);
    }
    return response;
  }

  // /dashboard, /vault, and /room/* already query profiles and redirect to
  // /onboarding if missing; skip the duplicate profile DB round-trip here.
  if (
    pathname === "/dashboard" ||
    pathname === "/vault" ||
    pathname === "/room" ||
    pathname.startsWith("/room/")
  ) {
    return response;
  }

  // Authenticated user: fetch profile role once.
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  // Authenticated without a profile/role -> /onboarding?next=...
  if (!profile) {
    if (pathname !== "/onboarding") {
      const onboardingUrl = new URL("/onboarding", request.url);
      const target =
        next || (pathname.startsWith("/room") ? pathname : null);
      if (target) onboardingUrl.searchParams.set("next", target);
      return NextResponse.redirect(onboardingUrl);
    }
    return response;
  }

  // Authenticated with a profile: redirect / straight to their home, and keep
  // them out of /login and /onboarding.
  if (
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/onboarding"
  ) {
    const home = profile.role === "tutor" ? "/dashboard" : "/vault";
    const dest = pathname === "/" ? home : next || home;
    return NextResponse.redirect(new URL(dest, request.url));
  }

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
