import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

// Server-only status toggle (Got it / Still unsure). A student can ONLY
// update the status of their OWN vault card — enforced both by the .eq()
// filter here and the vault_cards_update_own_student RLS policy.

const VALID_STATUSES = new Set(["got_it", "still_unsure"]);

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const { status } = body as Record<string, unknown>;

  if (
    typeof status !== "string" ||
    !VALID_STATUSES.has(status)
  ) {
    return NextResponse.json(
      { error: "status must be got_it or still_unsure" },
      { status: 400 }
    );
  }

  const { data: updated, error } = await supabase
    .from("vault_cards")
    .update({ status })
    .eq("id", id)
    .eq("student_id", user.id)
    .select("id, status")
    .maybeSingle();

  if (error) {
    console.error("vault [id] route: update failed", error);
    return NextResponse.json(
      { error: "Could not update the card. Please try again." },
      { status: 500 }
    );
  }

  if (!updated) {
    return NextResponse.json({ error: "Card not found" }, { status: 404 });
  }

  return NextResponse.json({ id: updated.id, status: updated.status });
}
