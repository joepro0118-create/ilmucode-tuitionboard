# TuitionBoard

**Meet is for talking. TuitionBoard is for working:** a live SPM whiteboard that gives the tutor a private AI second opinion on a student's step, and a Mistake Vault that turns every correction into chapter-organised revision.

Built for Malaysian SPM (Form 4 & Form 5) online tuition across **Biology**, **Chemistry**, and **Physics**.

---

## Key Features

- **Shared Infinite Whiteboard:** Custom HTML5 canvas using pointer events (mouse, touch, stylus), smooth quadratic curves, world coordinates, pan/zoom, marquee stroke moving, undo/redo, and tutor board-lock toggle.
- **Live Sync & Presence:** Real-time drawing and presence over Supabase Realtime (`room:{id}`), backed by paginated persistence in `board_strokes` so late joiners and refreshes load the full board.
- **Private Two-Pass AI Check (Tutor-Only):**
  1. **Pass 1 (`ilmu-vision-v1.3`):** Unprimed literal OCR of the cropped step (with white padding and blank/erased-ink pixel verification) so the model does not hallucinate textbook formulas.
  2. **Pass 2 (`ilmu-glm-5.3-flash`):** Subject- and chapter-aware SPM verification returning structured JSON (`verdict`, `title`, `explanation`, `mistake_type`, `chapter_guess`).
- **Tutor Control & Privacy Boundary:** Review notes appear as private floating dashed cards (`"Only you can see this"`). Nothing reaches the student's browser until the tutor explicitly clicks **Share to student**.
- **Mistake Vault (`/vault`):** Tutors save the cropped handwritten step + editable note to a student's Vault under the relevant subject & KSSM chapter. Students can jump back into recent rooms and mark cards **Got it** or **Still unsure**.

---

## Architecture & Privacy Guarantee

```mermaid
flowchart LR
  Tutor["Tutor Browser"] -->|"1. Cropped PNG (POST /api/review)"| API["Next.js Server Route"]
  API -->|"2a. Pass 1: Literal OCR"| Vision["ilmu-vision-v1.3"]
  API -->|"2b. Pass 2: SPM Check"| GLM["ilmu-glm-5.3-flash"]
  API -->|"3. Private NoteItem (client state only)"| Tutor
  Tutor -->|"4. Explicit Share (SharedNote subset only)"| RT["Supabase Realtime + shared_notes"]
  RT -->|"verdict, title, explanation (NO transcription/crop)"| Student["Student Browser"]
  Tutor -->|"5. Save to Vault (POST /api/vault)"| Vault["vault-images Storage + vault_cards"]
  Vault -->|"Short-lived signed URLs"| Student
```

---

## Tech Stack

- **Frontend / Backend:** Next.js 15.5 (App Router, React 19, TypeScript) + Tailwind CSS v4
- **Database, Auth, Storage, Realtime:** Supabase (Auth with Google + email/password, Postgres with RLS, private `vault-images` bucket, Realtime Broadcast & Presence)
- **AI Models:** `ilmu-vision-v1.3` & `ilmu-glm-5.3-flash` via OpenAI-compatible server-side endpoint (`lib/ai.ts`)

---

## Local Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment variables:**
   Copy `.env.example` to `.env` and fill in your Supabase and ILMU keys:
   ```env
   ILMU_API_BASE_URL=
   ILMU_API_KEY=
   USE_MOCK_AI=true

   NEXT_PUBLIC_SUPABASE_URL=
   NEXT_PUBLIC_SUPABASE_ANON_KEY=
   SUPABASE_SERVICE_ROLE_KEY=
   ```
   *(Set `USE_MOCK_AI=true` to test the UI offline without spending ILMU API credits.)*

3. **Apply database schema & RLS policies:**
   - For a **new** Supabase project: run [`supabase/schema.sql`](./supabase/schema.sql) in the Supabase SQL Editor.
   - For an **existing** project already running the initial schema: run [`supabase/migrations/20261205_rls_hardening.sql`](./supabase/migrations/20261205_rls_hardening.sql) to apply the hardened RLS policies, role-change protection trigger, and `board_strokes` index.

4. **Run locally & verify:**
   ```bash
   npm run dev
   npm run lint
   npx tsc --noEmit
   npm run build
   ```
