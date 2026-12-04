// Server-only AI review module.
// Never import this file in client components — ILMU_API_KEY must stay on the server.

export type ReviewVerdict = "correct" | "possible_mistake" | "not_sure";

export type MistakeType =
  | "missing_keyword"
  | "calculation_error"
  | "wrong_unit"
  | "concept_error"
  | "other";

export interface ReviewInput {
  /** Base64-encoded image bytes or a full data URL (data:image/png;base64,...). */
  image: string;
  /** MIME type when `image` is raw base64. Defaults to "image/png". */
  mimeType?: string;
  subject: string;
  form: number | string;
  chapter: string;
}

export interface ReviewResult {
  transcription: string;
  verdict: ReviewVerdict;
  title: string;
  explanation: string;
  mistake_type?: MistakeType;
  chapter_guess?: string;
}

const VALID_VERDICTS = new Set<ReviewVerdict>([
  "correct",
  "possible_mistake",
  "not_sure",
]);

const VALID_MISTAKE_TYPES = new Set<MistakeType>([
  "missing_keyword",
  "calculation_error",
  "wrong_unit",
  "concept_error",
  "other",
]);

function buildSystemPrompt(subject: string): string {
  return `You are a careful SPM ${subject} tutor's assistant. Read the student's handwritten working and check it.
Transcribe what is written exactly, including mistakes, before judging. Do not silently correct the working.
If any part is unclear, or you are not confident, return "not_sure".
Do not invent errors in correct working.
Mention the missing SPM keyword when relevant.
Verdict consistency:
- If your explanation says a line is wrong, points out an error, or gives a correction, verdict MUST be "possible_mistake".
- If verdict is "not_sure", explanation must say what is unclear (e.g. unclear handwriting), NOT give a correction.
- Include "chapter_guess" ONLY when the working clearly belongs to a specific SPM ${subject} chapter; otherwise omit it.

Return JSON only (no markdown fences, no extra text) with this exact shape:
{
  "transcription": "numbered lines, formulae as plain text like H2O, arrows as ->, unreadable parts as [unclear]",
  "verdict": "correct" | "possible_mistake" | "not_sure",
  "title": "short summary title",
  "explanation": "max 2 lines, name the line number that is wrong",
  "mistake_type": "missing_keyword" | "calculation_error" | "wrong_unit" | "concept_error" | "other",
  "chapter_guess": "optional — only if clearly identifiable, otherwise omit"
}`;
}

function toDataUrl(image: string, mimeType = "image/png"): string {
  const trimmed = image.trim();
  if (trimmed.startsWith("data:")) {
    return trimmed;
  }
  return `data:${mimeType};base64,${trimmed}`;
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function isMostlyUnclear(transcription: string): boolean {
  const trimmed = transcription.trim();
  if (!trimmed) return true;

  const unclearMatches = trimmed.match(/\[unclear\]/gi) ?? [];
  if (unclearMatches.length === 0) return false;

  // Remove [unclear] markers, line numbers (e.g. "1."), and punctuation to see
  // how much actual readable content remains.
  const withoutUnclear = trimmed
    .replace(/\[unclear\]/gi, " ")
    .replace(/^\s*\d+[.)]\s*/gm, " ")
    .replace(/[^\p{L}\p{N}]/gu, "");

  if (withoutUnclear.length < 4) return true;

  const tokens = trimmed
    .replace(/^\s*\d+[.)]\s*/gm, " ")
    .split(/\s+/)
    .filter(Boolean);

  return unclearMatches.length / Math.max(tokens.length, 1) >= 0.5;
}

function looksLikeCorrection(explanation: string): boolean {
  const text = explanation.trim();
  if (!text) return false;
  // If the explanation is explicitly saying handwriting/image is unclear, keep "not_sure".
  if (/\b(unclear|unreadable|illegible|hard to read|cannot read|can't read|blurry)\b/i.test(text)) {
    return false;
  }
  return /\b(wrong|incorrect|mistake|error|should be|instead of|missing|forgot|omitted|does not equal|doesn't equal|equals?\s+-?\d|not\s+-?\d|wrong unit|unbalanced)\b/i.test(
    text
  );
}

function clampTwoLines(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.slice(0, 2).join("\n");
}

function fallbackNotSure(
  reason: string,
  transcription = ""
): ReviewResult {
  return {
    transcription,
    verdict: "not_sure",
    title: "Could not verify working",
    explanation: clampTwoLines(reason),
  };
}

function parseAndValidateReview(rawContent: string): ReviewResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFences(rawContent));
  } catch {
    return fallbackNotSure(
      "AI response was not valid JSON; please review this step manually."
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fallbackNotSure(
      "AI response had an unexpected format; please review this step manually."
    );
  }

  const obj = parsed as Record<string, unknown>;

  const rawTranscription = Array.isArray(obj.transcription)
    ? obj.transcription.map((line) => String(line ?? "")).join("\n")
    : typeof obj.transcription === "string"
      ? obj.transcription
      : "";
  const transcription = rawTranscription.trim();

  if (isMostlyUnclear(transcription)) {
    return fallbackNotSure(
      "Handwriting was empty or mostly unclear; please inspect the working directly.",
      transcription
    );
  }

  let verdict: ReviewVerdict = VALID_VERDICTS.has(obj.verdict as ReviewVerdict)
    ? (obj.verdict as ReviewVerdict)
    : "not_sure";

  const rawExplanation =
    typeof obj.explanation === "string" && obj.explanation.trim().length > 0
      ? clampTwoLines(obj.explanation)
      : "";

  // Consistency check: if verdict is "not_sure" but the explanation actually
  // states a line is wrong or gives a correction, upgrade to "possible_mistake".
  if (verdict === "not_sure" && looksLikeCorrection(rawExplanation)) {
    verdict = "possible_mistake";
  }

  const title =
    typeof obj.title === "string" && obj.title.trim().length > 0
      ? obj.title.trim()
      : verdict === "correct"
        ? "Working looks correct"
        : verdict === "possible_mistake"
          ? "Possible mistake found"
          : "Needs manual check";

  const explanation =
    rawExplanation ||
    (verdict === "not_sure"
      ? "Could not confidently verify this working."
      : "");

  const mistake_type = VALID_MISTAKE_TYPES.has(obj.mistake_type as MistakeType)
    ? (obj.mistake_type as MistakeType)
    : undefined;

  const rawChapterGuess =
    typeof obj.chapter_guess === "string" ? obj.chapter_guess.trim() : "";
  const chapter_guess =
    rawChapterGuess.length > 0 &&
    !/^(none|null|n\/a|unknown|unclear|general|other)$/i.test(rawChapterGuess)
      ? rawChapterGuess
      : undefined;

  return {
    transcription,
    verdict,
    title,
    explanation,
    ...(mistake_type ? { mistake_type } : {}),
    ...(chapter_guess ? { chapter_guess } : {}),
  };
}

/**
 * Single-call vision model request. Kept isolated so a second-pass check
 * (e.g. with ilmu-glm-5.3-flash) can be layered in later if needed.
 */
async function callVisionModel(input: ReviewInput): Promise<string> {
  const baseUrl = process.env.ILMU_API_BASE_URL?.replace(/\/+$/, "");
  const apiKey = process.env.ILMU_API_KEY;

  if (!baseUrl || !apiKey) {
    throw new Error(
      "Missing ILMU_API_BASE_URL or ILMU_API_KEY environment variables."
    );
  }

  const dataUrl = toDataUrl(input.image, input.mimeType ?? "image/png");
  const userText = [
    `Subject: ${input.subject}`,
    `Form: ${input.form}`,
    `Chapter: ${input.chapter}`,
    "Transcribe the student's handwritten working and check it. Return JSON only.",
  ].join("\n");

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "ilmu-vision-v1.3",
      messages: [
        { role: "system", content: buildSystemPrompt(input.subject) },
        {
          role: "user",
          content: [
            { type: "text", text: userText },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
      max_tokens: 500,
    }),
  });

  const rawText = await response.text();
  if (!response.ok) {
    throw new Error(`ILMU API HTTP ${response.status}: ${rawText}`);
  }

  const data = JSON.parse(rawText) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new Error("ILMU API response missing choices[0].message.content");
  }
  return content;
}

/**
 * Review a cropped student working image in a single ilmu-vision-v1.3 call.
 */
export async function reviewHandwriting(
  input: ReviewInput
): Promise<ReviewResult> {
  if (typeof window !== "undefined") {
    throw new Error("reviewHandwriting must only be called on the server.");
  }

  const start = performance.now();

  if (process.env.USE_MOCK_AI === "true") {
    await new Promise((r) => setTimeout(r, 150));
    const elapsedMs = Math.round(performance.now() - start);
    console.info(`[lib/ai] reviewHandwriting (mock) completed in ${elapsedMs} ms`);
    return {
      transcription: "1. T1^2 / r1^3 = T2^2 / r2^3\n2. 1^2 / (1.50 x 10^11)^3 = 1.88^2 / x\n3. x = 7.9524",
      verdict: "possible_mistake",
      title: "Missing power of 10 and cube root",
      explanation:
        "Line 3 drops x 10^33 from r^3 and forgets to take the cube root to find r.",
      mistake_type: "calculation_error",
      chapter_guess: input.chapter,
    };
  }

  try {
    const rawContent = await callVisionModel(input);
    const elapsedMs = Math.round(performance.now() - start);
    console.info(
      `[lib/ai] reviewHandwriting (ilmu-vision-v1.3) completed in ${elapsedMs} ms`
    );
    return parseAndValidateReview(rawContent);
  } catch (err) {
    const elapsedMs = Math.round(performance.now() - start);
    console.error(
      `[lib/ai] reviewHandwriting failed after ${elapsedMs} ms:`,
      err
    );
    return fallbackNotSure(
      "AI review could not be completed; please check this step manually."
    );
  }
}
