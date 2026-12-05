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
  /** Optional caller abort signal (e.g. client cancelled or re-dragged). */
  signal?: AbortSignal;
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

const OCR_SYSTEM_PROMPT = `You are a literal handwriting OCR transcriber.
Transcribe ONLY the exact characters, words, numbers, symbols, or equations visibly written in the image.
Format as numbered lines (1., 2., ...). Use plain text for formulae (e.g. H2O) and -> for arrows.
If the image contains a drawn diagram, chemical structure, graph, or fraction layout, transcribe all visible labels, bonds, arrows, axes, and spatial connections literally (e.g. [diagram: ...]) without guessing missing labels.
If the image is blank or contains no readable handwriting, reply with exactly: [blank]
If a word, symbol, or line is illegible or just scribbles, write [unclear] for that part.
NEVER guess, invent, or complete equations or text that are not visibly written in the image.
Return ONLY the transcription text, with no commentary or markdown fences.`;

function buildCheckerSystemPrompt(subject: string): string {
  return `You are a careful SPM ${subject} tutor's assistant. You are given a literal OCR transcription of a student's handwritten whiteboard selection. Check the working.
Rules:
- Copy the provided transcription into "transcription" verbatim. Never invent, rewrite, or silently correct the transcription.
- If the transcription is blank, mostly [unclear], random words/greetings (e.g. "Hello"), doodles, or NOT ${subject} working that can be verified, you MUST return verdict "not_sure", explain briefly what was seen (e.g. not ${subject} working), and omit "chapter_guess" and "mistake_type".
- If any line has an error (e.g. unbalanced chemical equation, wrong formula, calculation error, wrong unit, concept error, or missing SPM keyword), verdict MUST be "possible_mistake" and explanation must name the line number that is wrong.
- Do not invent errors in correct working.
- Mention the missing SPM keyword when relevant.
- Verdict consistency:
  - If your explanation says a line is wrong, points out an error, or gives a correction, verdict MUST be "possible_mistake".
  - If verdict is "not_sure", explanation must say what is unclear or why it cannot be verified, NOT give a correction.
  - Include "chapter_guess" ONLY when the working clearly belongs to a specific SPM ${subject} chapter; otherwise omit it.

Return JSON only (no markdown fences, no extra text) with this exact shape:
{
  "transcription": "exact transcription provided",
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

function isBlankTranscription(transcription: string): boolean {
  const trimmed = transcription.trim();
  return !trimmed || /^\[blank\]$/i.test(trimmed);
}

function isMostlyUnclear(transcription: string): boolean {
  const trimmed = transcription.trim();
  if (isBlankTranscription(trimmed)) return true;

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
  if (lines.length === 0) return "";
  const joined =
    lines.length <= 2
      ? lines.join("\n")
      : `${lines[0]}\n${lines.slice(1).join(" ")}`;
  if (joined.length <= 280) return joined;
  const cut = joined.slice(0, 277);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 180 ? cut.slice(0, lastSpace) : cut).trimEnd()}...`;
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

function parseAndValidateReview(
  rawContent: string,
  ocrTranscription?: string
): ReviewResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFences(rawContent));
  } catch {
    return fallbackNotSure(
      "AI response was not valid JSON; please review this step manually.",
      ocrTranscription ?? ""
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fallbackNotSure(
      "AI response had an unexpected format; please review this step manually.",
      ocrTranscription ?? ""
    );
  }

  const obj = parsed as Record<string, unknown>;

  const rawTranscription = Array.isArray(obj.transcription)
    ? obj.transcription.map((line) => String(line ?? "")).join("\n")
    : typeof obj.transcription === "string"
      ? obj.transcription
      : "";
  // Prefer the literal OCR transcription from Pass 1 so Pass 2 can never
  // invent or silently alter what was visibly written on the board.
  const transcription = (ocrTranscription?.trim() || rawTranscription.trim());

  if (isMostlyUnclear(transcription)) {
    return fallbackNotSure(
      "Handwriting was empty or mostly unclear; please inspect the working directly.",
      isBlankTranscription(transcription) ? "" : transcription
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

  const mistake_type =
    verdict !== "not_sure" &&
    VALID_MISTAKE_TYPES.has(obj.mistake_type as MistakeType)
      ? (obj.mistake_type as MistakeType)
      : undefined;

  const rawChapterGuess =
    typeof obj.chapter_guess === "string" ? obj.chapter_guess.trim() : "";
  const chapter_guess =
    verdict !== "not_sure" &&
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

function getIlmuConfig(): { baseUrl: string; apiKey: string } {
  const baseUrl = process.env.ILMU_API_BASE_URL?.replace(/\/+$/, "");
  const apiKey = process.env.ILMU_API_KEY;

  if (!baseUrl || !apiKey) {
    throw new Error(
      "Missing ILMU_API_BASE_URL or ILMU_API_KEY environment variables."
    );
  }
  return { baseUrl, apiKey };
}

const UPSTREAM_TIMEOUT_MS = 15_000;

async function callIlmuChat(
  payload: Record<string, unknown>,
  callerSignal?: AbortSignal
): Promise<string> {
  const { baseUrl, apiKey } = getIlmuConfig();
  const timeoutSignal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  const signal = callerSignal
    ? AbortSignal.any([callerSignal, timeoutSignal])
    : timeoutSignal;

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
    signal,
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
 * Pass 1: Pure literal OCR with ilmu-vision-v1.3 (temperature 0, NO subject or
 * chapter priming) so the vision model cannot hallucinate textbook equations
 * from the room's topic when the selection is blank, scribbles, or off-topic.
 */
async function transcribeImage(input: ReviewInput): Promise<string> {
  const dataUrl = toDataUrl(input.image, input.mimeType ?? "image/png");
  const raw = await callIlmuChat(
    {
      model: "ilmu-vision-v1.3",
      temperature: 0,
      max_tokens: 300,
      messages: [
        { role: "system", content: OCR_SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Transcribe literally what is written in this image.",
            },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
    },
    input.signal
  );
  return stripCodeFences(raw).trim();
}

/**
 * Pass 2: Subject-aware verification with ilmu-glm-5.3-flash on the literal
 * OCR transcription.
 */
async function checkTranscription(
  transcription: string,
  input: ReviewInput
): Promise<string> {
  const userText = [
    `Subject: ${input.subject}`,
    `Form: ${input.form}`,
    `Chapter: ${input.chapter}`,
    "Literal transcription from the board:",
    transcription,
    "Check the working above. Return JSON only.",
  ].join("\n");

  return callIlmuChat(
    {
      model: "ilmu-glm-5.3-flash",
      temperature: 0,
      max_tokens: 600,
      messages: [
        { role: "system", content: buildCheckerSystemPrompt(input.subject) },
        { role: "user", content: userText },
      ],
    },
    input.signal
  );
}

/**
 * Review a cropped student working image using a 2-pass pipeline:
 * 1. Unprimed literal OCR via ilmu-vision-v1.3
 * 2. SPM working verification via ilmu-glm-5.3-flash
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
    const ocrTranscription = await transcribeImage(input);

    if (isMostlyUnclear(ocrTranscription)) {
      const elapsedMs = Math.round(performance.now() - start);
      console.info(
        `[lib/ai] reviewHandwriting (ilmu-vision-v1.3 OCR-only, unclear/blank) completed in ${elapsedMs} ms`
      );
      return fallbackNotSure(
        "Handwriting was empty or mostly unclear; please inspect the working directly.",
        isBlankTranscription(ocrTranscription) ? "" : ocrTranscription
      );
    }

    const rawCheck = await checkTranscription(ocrTranscription, input);
    const elapsedMs = Math.round(performance.now() - start);
    console.info(
      `[lib/ai] reviewHandwriting (ilmu-vision-v1.3 + ilmu-glm-5.3-flash) completed in ${elapsedMs} ms`
    );
    return parseAndValidateReview(rawCheck, ocrTranscription);
  } catch (err) {
    const elapsedMs = Math.round(performance.now() - start);
    if (input.signal?.aborted) {
      console.info(
        `[lib/ai] reviewHandwriting aborted by client after ${elapsedMs} ms`
      );
      return fallbackNotSure("Review cancelled.");
    }
    console.error(
      `[lib/ai] reviewHandwriting failed after ${elapsedMs} ms:`,
      err
    );
    return fallbackNotSure(
      "AI review could not be completed; please check this step manually."
    );
  }
}
