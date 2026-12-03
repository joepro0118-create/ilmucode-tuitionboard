# TuitionBoard (Live Tuition Whiteboard): Product Requirements Document

Updated v0.2 · ILMUcode hackathon · Working title: **TuitionBoard**

> **Note:** This PRD is updated to reflect the locked v1 hackathon scope, stack, and priorities.

## 1. Overview

A web app for live online tuition for Malaysian SPM students (Form 4 and Form 5) and their tutor. The tutor and student join one room with a shared whiteboard. When the tutor is unsure about a student's step, they drag a box around it and an AI buddy gives a **private** second opinion as a floating note box beside the step. The tutor can **Share** it to the student, **Dismiss** it, or **Save** it to a **Mistake Vault**, which the student can open any time, organised by subject then chapter.

Voice and camera stay on the tools tutors already use (Google Meet, Zoom, WhatsApp call). Do NOT build video/voice.

**One-line pitch:** Meet is for talking. TuitionBoard is for working: a whiteboard that checks a step when the tutor asks, and a Vault that turns every mistake into revision.

## 2. Problem

Today a single online tuition session forces the tutor and student to switch between several tools:

- WhatsApp, for photos of handwritten working and quick questions
- A call app (Meet, Zoom), for voice and screen sharing
- PDFs of past-year papers and notes
- A weak or missing whiteboard (Google Meet has no useful built-in one)

Consequences:

1. Questions, workings and corrections get buried in chat history within days.
2. It is unclear which photo answers which question.
3. The tutor has no second opinion when unsure, and no record of recurring mistakes.
4. Before an exam, the student must scroll through hundreds of messages to find what they got wrong.

## 3. Goals and non-goals

### Goals

- G1. Let a tutor and student teach and learn on one shared board with no setup friction.
- G2. Give the tutor an on-demand, private AI second opinion on a selected step, with the tutor always in control.
- G3. Turn saved mistakes into a chapter-organised revision Vault the student can use between sessions.
- G4. Show working software used by at least 1 to 2 real students before judging.

### Non-goals for version 1

- Building our own video or voice call (use Meet, Zoom or WhatsApp alongside).
- AI that speaks to the student directly or marks work automatically.
- Pan and zoom, shape tools, text boxes on the board, and import of PDFs onto the board.
- Payments, scheduling, parent portals, and a native mobile app.
- Full syllabus coverage. Version 1 covers **Chemistry only** at Form 4 and 5 level.

## 4. Users

| User | Description | Main needs |
| --- | --- | --- |
| Tutor | Teaches SPM Chemistry students online. Uses a laptop, possibly a tablet or stylus. | Quick room setup, a board that works, a second opinion when unsure, a record of student mistakes |
| Student | Secondary school student (Form 4/5, many under 18). Joins on laptop or phone. | Easy joining (one tap), one place for corrections, organised revision before exams |

Collect only **name** and **email**, since many students are minors.

## 5. Key scenarios

### Scenario A: Starting a session

1. The tutor logs in and taps **New room**.
2. The tutor picks subject (**Chemistry**), form (**4** or **5**), and chapter.
3. The tutor copies the unique room link (`/room/[id]`) and sends it to the student on WhatsApp.
4. A logged-in student opens the link and joins in one tap.

### Scenario B: Checking a step

1. The student writes a working on the board (or the tutor does).
2. The tutor selects the **Review** tool and drags a rectangle around the step.
3. A small "checking..." state appears on the selected box without freezing the board.
4. A ring appears on the flagged region and a **private** floating note box appears beside it with a verdict and a short explanation.
5. The tutor chooses **Share to student**, **Dismiss**, or **Save to Vault**.

### Scenario C: Revising later

1. The student logs in on their own, any time, and opens `/vault`.
2. They pick a subject, then a chapter (chapters with no cards are hidden).
3. They see saved mistake cards with the cropped image of the step, the note text, mistake type, and date.
4. They mark each card **Got it** or **Still unsure**.

## 6. Functional requirements

### Must build (v1)

#### 6.1 Auth and roles
- Sign up / log in with Google or email + password (Supabase Auth).
- On first login, the user picks a role: `tutor` or `student`. Collect only `name` and `email`.
- Row Level Security (RLS): students can only read their own Vault cards; tutors can only see their own rooms.

#### 6.2 Rooms
- Tutor: "New room" -> choose subject, form (4 or 5), chapter -> creates a room with a unique link `/room/[id]`.
- Seed chapters in `lib/chapters.ts` (Chemistry only for v1):
  - **Form 4:** Introduction to Chemistry; Matter and the Atomic Structure; The Mole Concept, Chemical Formulae and Equations; The Periodic Table; Chemical Bonds; Acids, Bases and Salts; Rate of Reaction; Manufactured Substances in Industry.
  - **Form 5:** Redox Equilibrium; Carbon Compounds; Thermochemistry; Polymers; Consumer and Industrial Chemistry.
- A logged-in student opens the link and joins in one tap.

#### 6.3 Whiteboard (custom HTML canvas, no tldraw)
- Tools: pen (3 colours, 2 thicknesses), eraser, clear, undo, and a **Review** select tool.
- Mobile-friendly (students may join on a phone browser). Pointer events for mouse, touch, and stylus.
- Strokes stored as arrays of points in normalised board coordinates, so every screen size shows the same board.
- Live sync via Supabase Realtime Broadcast on channel `room:{id}`. Send strokes as they are drawn (throttled). Save finished strokes to `board_strokes` table so late joiners and refreshes load the full board.
- Tutor can lock the board (only the tutor draws).

#### 6.4 Review tool and AI call
- With the Review tool, the tutor drags a rectangle. Crop that region of the canvas to a PNG and POST it to `/api/review` with `subject`, `form`, and `chapter`.
- The API route calls `ilmu-vision-v1.3` (via `lib/ai.ts`) and returns JSON only:
  `{ verdict: "correct" | "possible_mistake" | "not_sure", title, explanation (max 2 lines), region (optional box inside the crop), mistake_type (missing_keyword | calculation_error | wrong_unit | concept_error | other), chapter_guess (optional) }`.
- Validate the JSON; if parsing fails, return `verdict: "not_sure"`.
- Prompt the model to act as a careful SPM Chemistry tutor's assistant, to say `"not_sure"` when handwriting is unclear instead of guessing, and to mention the SPM keyword when one is missing.
- Never freeze the board while waiting. Show a small "checking..." state on the selected box.

#### 6.5 Private note box (the key UI)
- The AI answer appears as a floating note near the selected step: semi-transparent, dashed border, label `"Only you can see this"` with an eye-slash icon.
- Title bar shows the title and a verdict icon. The note can be dragged by its title bar, resized by a corner handle, minimised to a title-only tab, and deleted.
- Draw a ring on the board around the flagged region.
- Buttons: **Share to student**, **Dismiss**, **Save to Vault**.
- **PRIVACY RULE:** The review result lives ONLY in the tutor's client state. Never broadcast it on the room channel. Only when the tutor taps Share, broadcast a `shared_note` event; students then see it with a solid border and a `"Shared"` label. Deleting a shared note removes it from students' boards.
- Add a small reminder in the tutor view: `"Don't screen-share this tab."`

#### 6.6 Mistake Vault
- Save to Vault stores a card: cropped image (Supabase Storage), note text, subject, chapter (defaults to the room's chapter, one-tap change), `mistake_type`, date, `room_id`.
- Student page `/vault`: subject -> chapter list with a card count per chapter; open a chapter to see the cards. Each card has **"Got it"** / **"Still unsure"**. Hide chapters with no cards.

### Nice to have (only if everything above works)
- AI session brief when creating a room (key points, common mistakes, keywords, 3 to 5 warm-up questions) in a collapsible tutor-only panel.
- Buddy dot that pulses when the tutor pauses writing.

## 7. Tech stack & AI design

- **Frontend / Backend:** Next.js (App Router, TypeScript) + Tailwind CSS, deployed on Vercel.
- **Auth, Database, Storage, Realtime:** Supabase (Auth with Google + email/password, Postgres with RLS, Storage for step images, Realtime Broadcast channels `room:{id}`).
- **AI (ILMU models, credits provided by ILMUcode):**
  - Vision model: `ilmu-vision-v1.3` (reads the cropped board image)
  - Optional second check: `ilmu-glm-5.3-flash`
  - All model calls go behind ONE function in `lib/ai.ts`, using `ILMU_API_BASE_URL` and `ILMU_API_KEY` from server environment variables. The API key is NEVER in browser code.
  - `USE_MOCK_AI=true` env flag returns a fake review so the UI can be built and tested without the API.

## 8. Database schema (draft)

- `profiles(id, name, email, role)`
- `rooms(id, tutor_id, subject, form, chapter, locked, created_at)`
- `board_strokes(id, room_id, data, created_at)`
- `vault_cards(id, student_id, room_id, subject, chapter, mistake_type, image_url, note, status, created_at)`

## 9. Acceptance tests (all must pass)

1. Tutor creates a room; student joins on a phone; both draw and see each other live.
2. A refresh or late join shows the full board.
3. Tutor selects a step; a private note appears in under about 6 seconds.
4. The student's screen shows NOTHING from the note until Share is pressed (verify in the network tab that no review data reaches the student's browser).
5. Save to Vault creates a card that appears under the right chapter on the student's `/vault` page.
