import fs from "node:fs";
import path from "node:path";

/**
 * Step 0: Standalone vision test script for ilmu-vision-v1.3.
 *
 * Usage:
 *   node scripts/vision-test.ts <path-to-handwritten-image>
 *
 * Environment variables (can be placed in .env):
 *   ILMU_API_BASE_URL - Base URL for the ILMU API
 *   ILMU_API_KEY      - API key for the ILMU API
 *   USE_MOCK_AI       - Set to "true" to test locally without calling the API
 */

function loadEnvIfPresent() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
  }
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "application/octet-stream";
}

async function main() {
  loadEnvIfPresent();

  const imageArg = process.argv[2];
  if (!imageArg) {
    console.error("Usage: node scripts/vision-test.ts <path-to-image>");
    process.exitCode = 1;
    return;
  }

  const imagePath = path.resolve(process.cwd(), imageArg);
  if (!fs.existsSync(imagePath)) {
    console.error(`Image not found: ${imagePath}`);
    process.exitCode = 1;
    return;
  }

  const imageBuffer = fs.readFileSync(imagePath);
  const base64Image = imageBuffer.toString("base64");
  const mimeType = getMimeType(imagePath);

  const useMock = process.env.USE_MOCK_AI === "true";
  const baseUrl = process.env.ILMU_API_BASE_URL?.replace(/\/+$/, "");
  const apiKey = process.env.ILMU_API_KEY;

  if (!useMock && (!baseUrl || !apiKey)) {
    console.error(
      "Missing ILMU_API_BASE_URL or ILMU_API_KEY. Set them in .env or run with USE_MOCK_AI=true."
    );
    process.exitCode = 1;
    return;
  }

  const start = performance.now();

  if (useMock) {
    await new Promise((r) => setTimeout(r, 150));
    const elapsedMs = Math.round(performance.now() - start);
    console.log("=== MOCK REPLY ===");
    console.log(
      JSON.stringify(
        {
          verdict: "possible_mistake",
          title: "Check mole ratio",
          explanation:
            "Mock response: check the stoichiometric ratio and include units (mol).",
          mistake_type: "calculation_error",
        },
        null,
        2
      )
    );
    console.log(`\nTime taken: ${elapsedMs} ms`);
    return;
  }

  // NOTE: Assumes an OpenAI-compatible /chat/completions endpoint.
  // Update this payload if the ILMU API documentation specifies a different format.
  const endpoint = `${baseUrl}/chat/completions`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "ilmu-vision-v1.3",
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Read this handwritten Malaysian SPM Chemistry working. Transcribe what is written and point out any mistake. If the handwriting is unclear, say so instead of guessing.",
            },
            {
              type: "image_url",
              image_url: {
                url: `data:${mimeType};base64,${base64Image}`,
              },
            },
          ],
        },
      ],
      max_tokens: 400,
    }),
  });

  const elapsedMs = Math.round(performance.now() - start);
  const rawText = await response.text();

  if (!response.ok) {
    console.error(`HTTP ${response.status} (${elapsedMs} ms):`);
    console.error(rawText);
    process.exitCode = 1;
    return;
  }

  console.log(`=== ILMU VISION REPLY (${elapsedMs} ms) ===`);
  try {
    const data = JSON.parse(rawText);
    const reply = data?.choices?.[0]?.message?.content ?? rawText;
    console.log(reply);
  } catch {
    console.log(rawText);
  }
  console.log(`\nTime taken: ${elapsedMs} ms`);
}

main().catch((err) => {
  console.error("Error running vision test:", err);
  process.exit(1);
});
