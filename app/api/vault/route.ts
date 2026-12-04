import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

// Server-only Save-to-Vault endpoint. The client may only send roomId,
// studentId, the cropped image, the tutor-edited note text and an optional
// chapter / mistake_type. subject ALWAYS comes from the DB room row so a
// tampered client can never relabel the card.

const MAX_IMAGE_BASE64_LENGTH = 5_500_000; // ~4MB decoded

const ALLOWED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const VALID_MISTAKE_TYPES = new Set([
  "missing_keyword",
  "calculation_error",
  "wrong_unit",
  "concept_error",
  "other",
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

  const {
    roomId,
    studentId,
    imageBase64,
    mimeType,
    note,
    chapter,
    mistake_type,
  } = body as Record<string, unknown>;

  if (typeof roomId !== "string" || roomId.trim() === "") {
    return NextResponse.json(
      { error: "roomId is required" },
      { status: 400 }
    );
  }

  if (typeof studentId !== "string" || studentId.trim() === "") {
    return NextResponse.json(
      { error: "studentId is required" },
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

  if (typeof note !== "string" || note.trim() === "") {
    return NextResponse.json(
      { error: "note is required" },
      { status: 400 }
    );
  }
  const trimmedNote = note.trim();

  let validMistakeType: string | null = null;
  if (mistake_type !== undefined && mistake_type !== null) {
    if (
      typeof mistake_type !== "string" ||
      !VALID_MISTAKE_TYPES.has(mistake_type)
    ) {
      return NextResponse.json(
        { error: "Invalid mistake_type" },
        { status: 400 }
      );
    }
    validMistakeType = mistake_type;
  }

  // Always load subject from the DB — never trust a client-provided subject.
  const { data: room } = await supabase
    .from("rooms")
    .select("id, tutor_id, subject, chapter")
    .eq("id", roomId)
    .maybeSingle();

  if (!room) {
    return NextResponse.json({ error: "Room not found" }, { status: 404 });
  }

  if (room.tutor_id !== user.id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // The student must actually be a member of this room.
  const { data: membership } = await supabase
    .from("room_members")
    .select("student_id")
    .eq("room_id", roomId)
    .eq("student_id", studentId)
    .maybeSingle();

  if (!membership) {
    return NextResponse.json(
      { error: "Selected student is not a member of this room." },
      { status: 400 }
    );
  }

  // Resolve chapter: trimmed client chapter if non-empty, else room default.
  const resolvedChapter =
    typeof chapter === "string" && chapter.trim() !== ""
      ? chapter.trim()
      : room.chapter;

  const cardId = crypto.randomUUID();

  // Strip an optional data:...;base64, prefix before decoding.
  const commaIndex = imageBase64.indexOf(",");
  const rawBase64 =
    imageBase64.startsWith("data:") && commaIndex >= 0
      ? imageBase64.slice(commaIndex + 1)
      : imageBase64;
  const buffer = Buffer.from(rawBase64, "base64");

  const imagePath = `${roomId}/${cardId}.png`;
  const { error: uploadError } = await supabase.storage
    .from("vault-images")
    .upload(imagePath, buffer, {
      contentType: resolvedMimeType,
      upsert: false,
    });

  if (uploadError) {
    console.error("vault route: storage upload failed", uploadError);
    return NextResponse.json(
      { error: `Image upload failed: ${uploadError.message}` },
      { status: 500 }
    );
  }

  const { error: insertError } = await supabase.from("vault_cards").insert({
    id: cardId,
    student_id: studentId,
    room_id: roomId,
    subject: room.subject,
    chapter: resolvedChapter,
    mistake_type: validMistakeType,
    image_url: imagePath,
    note: trimmedNote,
    status: "still_unsure",
  });

  if (insertError) {
    console.error("vault route: vault_cards insert failed", insertError);
    // Best-effort cleanup so we don't orphan the uploaded image.
    await supabase.storage.from("vault-images").remove([imagePath]);
    return NextResponse.json(
      { error: "Could not save the Vault card. Please try again." },
      { status: 500 }
    );
  }

  return NextResponse.json(
    { id: cardId, subject: room.subject, chapter: resolvedChapter },
    { status: 201 }
  );
}
