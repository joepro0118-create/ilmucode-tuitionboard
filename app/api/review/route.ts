import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { reviewHandwriting } from "@/lib/ai";

// Server-only review endpoint. The client may only send the room id and the
// cropped image — subject, form, and chapter are ALWAYS read from the DB row
// so a tampered client can never retarget the AI prompt.

const MAX_IMAGE_BASE64_LENGTH = 5_500_000; // ~4MB decoded

const ALLOWED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (!profile || profile.role !== "tutor") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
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

  const { roomId, imageBase64, mimeType } = body as Record<string, unknown>;

  if (typeof roomId !== "string" || roomId.trim() === "") {
    return NextResponse.json(
      { error: "roomId is required" },
      { status: 400 }
    );
  }

  if (typeof imageBase64 !== "string" || imageBase64.trim() === "") {
    return NextResponse.json(
      { error: "imageBase64 is required" },
      { status: 400 }
    );
  }

  if (imageBase64.length > MAX_IMAGE_BASE64_LENGTH) {
    return NextResponse.json({ error: "Image too large" }, { status: 413 });
  }

  const resolvedMimeType =
    typeof mimeType === "string" && mimeType !== ""
      ? mimeType
      : "image/png";

  if (!ALLOWED_MIME_TYPES.has(resolvedMimeType)) {
    return NextResponse.json(
      { error: "mimeType must be image/png, image/jpeg, or image/webp" },
      { status: 400 }
    );
  }

  const { data: room } = await supabase
    .from("rooms")
    .select("id, tutor_id, subject, form, chapter")
    .eq("id", roomId)
    .maybeSingle();

  if (!room) {
    return NextResponse.json({ error: "Room not found" }, { status: 404 });
  }

  if (room.tutor_id !== user.id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const result = await reviewHandwriting({
    image: imageBase64,
    mimeType: resolvedMimeType,
    subject: room.subject,
    form: room.form,
    chapter: room.chapter,
  });

  return NextResponse.json(result, { status: 200 });
}
