# TuitionBoard — Build Plan & Progress

> Use this file as the handoff/context doc when starting a new chat. See [docs/PRD.md](./PRD.md) for the full product requirements.

## Current Status
- [x] **PRD Setup:** [docs/PRD.md](./PRD.md) updated to match hackathon scope.
- [x] **Step 0 — Vision Test:** [scripts/vision-test.ts](../scripts/vision-test.ts) created and verified against live `ilmu-vision-v1.3` (~1.64s response time, OpenAI-compatible `/chat/completions` format confirmed).
- [x] **Step 1 — Next.js Scaffold, Auth & Roles** (Next.js 15.5 + Tailwind v4, `supabase/schema.sql` with `room_members`, email/password auth first, onboarding role picker)
- [x] **Step 2 — Chapters & Rooms** (`lib/chapters.ts`, New Room form on `/dashboard`, `/room/[id]` with one-tap student join + copy-link for tutors)
- [x] **Step 3 — Custom HTML Canvas & Live Sync** (`lib/board-types.ts` normalised coords + `applyOps`, `components/Board.tsx` pointer-events canvas, throttled Realtime Broadcast on `room:{id}`, `board_strokes` persistence with 1 retry, reload on reconnect/tab-visible, tutor lock + Review select tool)
- [x] **Step 4 — Review Tool & AI Call (`lib/ai.ts` + `/api/review`)**
- [x] **Step 5 — Private Note Box & Sharing** (`lib/note-types.ts` with `SharedNote`/`NoteItem` + `isSharedNote` guard, `components/NoteBox.tsx` draggable/resizable/minimisable floating note (tutor: transcription + mistake_type + Share/Dismiss/Save-to-Vault; student: shared subset only), board rings, `shared_notes` table + RLS in `supabase/schema.sql`, `shared_note`/`shared_note_delete` broadcasts on `room:{id}`, "Don't screen-share this tab" tutor banner, reload of shared notes on reconnect/tab-visible)
- [x] **Step 6 — Mistake Vault (`/vault`)** (`app/api/vault/route.ts` + `app/api/vault/[id]/route.ts` with tutor-only insert / student-own status update, private `vault-images` Storage bucket + RLS on `storage.objects` (upload only for room-tutor, read only via own `vault_cards`), `profiles_select_room_tutor` policy for student names in the Save-to-Vault selector, `NoteBox` inline Save-to-Vault bar (student selector, editable note, chapter dropdown + one-tap AI chapter_guess, double-save guard via `NoteItem.savedToVault`), `RoomWorkspace` POST /api/vault wiring + member reload on reconnect/open, `/vault` page with 1h signed URLs + `components/VaultClient.tsx` grouped subject → chapter with "Got it" / "Still unsure" optimistic toggle)

---

## Verified Decisions & Environment
- **Stack:** Next.js (App Router, TypeScript) + Tailwind CSS (Vercel) + Supabase (Auth, Postgres, Storage, Realtime Broadcast).
- **AI API Format (verified in Step 0):**
  - Base URL: `ILMU_API_BASE_URL` (e.g. `https://api.ilmu.ai/v1`)
  - Endpoint: `POST ${ILMU_API_BASE_URL}/chat/completions` with `Authorization: Bearer ${ILMU_API_KEY}`
  - Payload: OpenAI-compatible `messages` with `type: "image_url"` (`data:image/...;base64,...`)
  - Models: `ilmu-vision-v1.3` (primary vision review), `ilmu-glm-5.3-flash` (optional second check)
  - Env flag: `USE_MOCK_AI=true` returns a mock review JSON for fast UI development.
  - All AI calls must live behind ONE server-only function in `lib/ai.ts`. Never expose `ILMU_API_KEY` to the browser.
- **Privacy Rule (Critical):**
  - AI review results live **only** in the tutor's client state. Never broadcast them on the room channel.
  - Only when the tutor taps **Share**, broadcast a `shared_note` event on `room:{id}`. Deleting a shared note removes it from students' boards.
- **Scope Guardrails:**
  - Chemistry only (Form 4 & Form 5) for v1.
  - Do NOT build video/voice (use Meet/Zoom/WhatsApp).
  - Do NOT use `tldraw` (custom HTML canvas with normalised coordinates + pointer events).
  - Only build Nice-to-Haves (AI session brief, pulsing buddy dot) after all Must-Build steps and acceptance tests pass.

---

## Step-by-Step Build Plan

### Step 0: Vision Test (Done)
- **Files:** `scripts/vision-test.ts`, `.env.example`
- **Verify:** `node scripts/vision-test.ts <path-to-image>` prints model reply and elapsed time.

### Step 1: App Scaffold, Supabase Schema, Auth & Roles
- **Goal:** Runnable Next.js (App Router, TS, Tailwind) app with Supabase Auth (Google + email/password) and first-login role selection (`tutor` or `student`).
- **Database (Supabase SQL + RLS):**
  - `profiles(id, name, email, role)` — collect only `name` and `email` (students may be under 18).
  - `rooms(id, tutor_id, subject, form, chapter, locked, created_at)` — RLS: tutors can only see/manage their own rooms; authenticated users can read a room by link to join.
  - `board_strokes(id, room_id, data, created_at)` — stores finished strokes for late joiners/refreshes.
  - `vault_cards(id, student_id, room_id, subject, chapter, mistake_type, image_url, note, status, created_at)` — RLS: students can only read/update their own Vault cards.
- **Key files:** `package.json`, `lib/supabase/client.ts`, `lib/supabase/server.ts`, `supabase/schema.sql`, `app/login/page.tsx`, `app/onboarding/page.tsx` (role picker), `app/page.tsx`.
- **Test:** Sign up with email/password or Google, pick role (`tutor` or `student`), refresh and confirm session + role persist.

### Step 2: Chapters & Rooms
- **Goal:** Tutors can create a Chemistry room and share `/room/[id]`; logged-in students join in one tap.
- **Key files:** `lib/chapters.ts` (Chemistry Form 4 & Form 5 KSSM chapters), `app/dashboard/page.tsx` ("New room" form), `app/room/[id]/page.tsx`.
- **Test:** Tutor creates a room (e.g. Chemistry, Form 4, Rate of Reaction), copies `/room/[id]`, student opens link in another browser/incognito and lands in the room.

### Step 3: Custom HTML Canvas & Live Sync
- **Goal:** Mobile-friendly shared whiteboard using pointer events (mouse, touch, stylus) and normalised coordinates (`0..1`).
- **Tools:** Pen (3 colours, 2 thicknesses), Eraser, Clear, Undo, Review select tool, and Tutor board-lock toggle.
- **Sync:** Supabase Realtime Broadcast on `room:{id}` (throttled while drawing) + persist finished strokes to `board_strokes`.
- **Key files:** `components/Whiteboard.tsx`, `lib/board-types.ts`.
- **Test:** Tutor on laptop + student on phone/second browser draw simultaneously and see live strokes; refreshing or joining late loads the full board; locking the board prevents student drawing.

### Step 4: Review Tool & AI Call
- **Goal:** Tutor drags a rectangle with the Review tool -> crops canvas region to PNG -> POSTs to `/api/review` -> returns validated JSON without freezing the board.
- **Key files:** `lib/ai.ts`, `app/api/review/route.ts`.
- **Response schema:**
  ```ts
  {
    verdict: "correct" | "possible_mistake" | "not_sure",
    title: string,
    explanation: string, // max 2 lines
    region?: { x: number; y: number; w: number; h: number },
    mistake_type?: "missing_keyword" | "calculation_error" | "wrong_unit" | "concept_error" | "other",
    chapter_guess?: string
  }
  ```
- **Guardrails:** Prompt as careful SPM Chemistry tutor's assistant; say `"not_sure"` if handwriting is unclear; mention missing SPM keywords; fallback to `verdict: "not_sure"` if JSON parsing fails. Show `"checking..."` state on the selected box.
- **Test:** Drag Review box over a step; board stays responsive while `"checking..."` shows; valid JSON returns in <6s (or instant in `USE_MOCK_AI=true`).

### Step 5: Private Note Box & Sharing
- **Goal:** Floating tutor-only note beside the selected step + board ring around flagged region.
- **Key files:** `components/PrivateNoteBox.tsx`, updates to `app/room/[id]/page.tsx`.
- **UI & Behaviour:**
  - Semi-transparent, dashed border, `"Only you can see this"` label with eye-slash icon.
  - Title bar (title + verdict icon), draggable by title bar, resizable by corner handle, minimisable to title-only tab, deletable.
  - Buttons: **Share to student**, **Dismiss**, **Save to Vault**.
  - Tutor view reminder: `"Don't screen-share this tab."`
  - **Share:** Broadcasts `shared_note` on `room:{id}` -> student sees solid-border note with `"Shared"` label; deleting a shared note removes it from student's board.
- **Test:** Verify in student browser's Network/WS tab that ZERO review data arrives until Tutor clicks **Share**.

### Step 6: Mistake Vault
- **Goal:** Save step crop + note to student's Mistake Vault; student reviews by subject -> chapter.
- **Key files:** `app/api/vault/route.ts`, `app/vault/page.tsx`, Supabase Storage bucket (e.g. `vault-images`).
- **Behaviour:**
  - Save to Vault uploads cropped PNG to Supabase Storage and inserts into `vault_cards` (chapter defaults to room's chapter, one-tap change).
  - `/vault`: subject -> chapter list with card counts (hide chapters with 0 cards); open chapter to view cards; toggle **"Got it"** / **"Still unsure"**.
- **Test:** Save a note to Vault, open `/vault` as the student, confirm card appears under the right chapter with its image and `"Got it"` / `"Still unsure"` toggle works.

---

## Acceptance Tests (All Must Pass)
1. Tutor creates a room; student joins on a phone; both draw and see each other live.
2. A refresh or late join shows the full board.
3. Tutor selects a step; a private note appears in under ~6 seconds.
4. The student's screen shows NOTHING from the note until Share is pressed (verify in network tab).
5. Save to Vault creates a card that appears under the right chapter on the student's `/vault` page.
