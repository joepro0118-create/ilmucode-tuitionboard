-- TuitionBoard schema (Step 1)
-- Run in the Supabase SQL editor. Uses gen_random_uuid() (pgcrypto is enabled
-- by default on Supabase; run "create extension if not exists pgcrypto;" if needed).

create extension if not exists pgcrypto;

-- ============ profiles ============
create table if not exists profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text not null,
  email text not null,
  role text not null check (role in ('tutor', 'student')),
  created_at timestamptz not null default now()
);

alter table profiles enable row level security;

-- Users can SELECT, INSERT and UPDATE only their own row.
create policy "profiles_select_own" on profiles
  for select to authenticated using (auth.uid() = id);

create policy "profiles_insert_own" on profiles
  for insert to authenticated with check (auth.uid() = id);

create policy "profiles_update_own" on profiles
  for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);

-- Security-definer helper for role checks without RLS recursion on profiles.
create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid();
$$;

-- Prevent users from escalating their own profile role (e.g. student -> tutor).
create or replace function public.prevent_profile_role_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.role is distinct from old.role then
    raise exception 'Changing profile role is not allowed';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_prevent_profile_role_change on profiles;
create trigger trg_prevent_profile_role_change
  before update on profiles
  for each row
  execute function public.prevent_profile_role_change();

-- ============ rooms ============
create table if not exists rooms (
  id uuid primary key default gen_random_uuid(),
  tutor_id uuid not null references profiles (id) on delete cascade,
  subject text not null,
  form int not null check (form in (4, 5)),
  chapter text not null,
  locked boolean not null default false,
  created_at timestamptz not null default now()
);

alter table rooms enable row level security;

-- NOTE: Any authenticated user can SELECT rooms (not just the owning tutor).
-- This keeps RLS simple for v1: students open a shared /room/[id] link and can
-- read the room row to join without a separate invite/membership check.
create policy "rooms_select_authenticated" on rooms
  for select to authenticated using (true);

-- Tutors can INSERT rooms where they are the tutor.
create policy "rooms_insert_own_tutor" on rooms
  for insert to authenticated with check (
    tutor_id = auth.uid() and public.current_user_role() = 'tutor'
  );

-- Tutors can UPDATE their own rooms.
create policy "rooms_update_own_tutor" on rooms
  for update to authenticated using (tutor_id = auth.uid()) with check (tutor_id = auth.uid());

-- Tutors can DELETE their own rooms.
create policy "rooms_delete_own_tutor" on rooms
  for delete to authenticated using (tutor_id = auth.uid());

-- ============ room_members ============
-- NOTE: Students insert a row here when they open /room/[id] (join in one tap),
-- and Vault card saves use the student from this table.
create table if not exists room_members (
  room_id uuid not null references rooms (id) on delete cascade,
  student_id uuid not null references profiles (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (room_id, student_id)
);

alter table room_members enable row level security;

-- Students can INSERT their own membership rows.
create policy "room_members_insert_own_student" on room_members
  for insert to authenticated with check (
    student_id = auth.uid() and public.current_user_role() = 'student'
  );

-- Students can SELECT their own membership rows.
create policy "room_members_select_own_student" on room_members
  for select to authenticated using (student_id = auth.uid());

-- Tutors can SELECT membership rows for rooms they own.
create policy "room_members_select_room_tutor" on room_members
  for select to authenticated using (
    exists (
      select 1 from rooms r
      where r.id = room_id and r.tutor_id = auth.uid()
    )
  );

-- ============ board_strokes ============
create table if not exists board_strokes (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms (id) on delete cascade,
  data jsonb not null,
  created_at timestamptz not null default now()
);

alter table board_strokes enable row level security;

-- The room's tutor or a joined student can read strokes.
create policy "board_strokes_select_tutor_or_member" on board_strokes
  for select to authenticated using (
    exists (
      select 1 from rooms r
      where r.id = board_strokes.room_id and r.tutor_id = auth.uid()
    )
    or exists (
      select 1 from room_members rm
      where rm.room_id = board_strokes.room_id and rm.student_id = auth.uid()
    )
  );

-- The room's tutor, or a joined student when the board is unlocked, can insert strokes.
create policy "board_strokes_insert_unlocked_member_or_tutor" on board_strokes
  for insert to authenticated with check (
    exists (
      select 1 from rooms r
      where r.id = board_strokes.room_id
        and (
          r.tutor_id = auth.uid()
          or (
            not r.locked
            and exists (
              select 1 from room_members rm
              where rm.room_id = board_strokes.room_id
                and rm.student_id = auth.uid()
            )
          )
        )
    )
  );

create index if not exists idx_board_strokes_room_created
  on board_strokes (room_id, created_at, id);

-- The room's tutor can DELETE strokes (e.g. clear board / undo).
create policy "board_strokes_delete_room_tutor" on board_strokes
  for delete to authenticated using (
    exists (
      select 1 from rooms r
      where r.id = room_id and r.tutor_id = auth.uid()
    )
  );

-- ============ vault_cards ============
create table if not exists vault_cards (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references profiles (id) on delete cascade,
  room_id uuid references rooms (id) on delete set null,
  subject text not null,
  chapter text not null,
  mistake_type text,
  image_url text not null,
  note text not null,
  status text not null default 'still_unsure' check (status in ('got_it', 'still_unsure')),
  created_at timestamptz not null default now()
);

alter table vault_cards enable row level security;

-- Students can SELECT only their own Vault cards.
create policy "vault_cards_select_own_student" on vault_cards
  for select to authenticated using (student_id = auth.uid());

-- Students can UPDATE only their own Vault cards (Got it / Still unsure).
create policy "vault_cards_update_own_student" on vault_cards
  for update to authenticated using (student_id = auth.uid()) with check (student_id = auth.uid());

-- Tutors can INSERT Vault cards for rooms they own (Save to Vault).
create policy "vault_cards_insert_room_tutor" on vault_cards
  for insert to authenticated with check (
    exists (
      select 1 from rooms r
      where r.id = room_id and r.tutor_id = auth.uid()
    )
  );

-- ============ shared_notes (Step 5) ============
-- PRIVACY RULE: `data` jsonb holds ONLY the SharedNote the tutor explicitly
-- shared: { id, rect, verdict, title, explanation, x, y }. It must NEVER
-- contain transcription, cropDataUrl, mistake_type or chapter_guess —
-- those are tutor-only and never leave the tutor's client state.
create table if not exists shared_notes (
  id uuid primary key,
  room_id uuid not null references rooms (id) on delete cascade,
  data jsonb not null,
  created_at timestamptz not null default now()
);

alter table shared_notes enable row level security;

-- The room's tutor can INSERT shared notes.
create policy "shared_notes_insert_room_tutor" on shared_notes
  for insert to authenticated with check (
    exists (
      select 1 from rooms r
      where r.id = room_id and r.tutor_id = auth.uid()
    )
  );

-- The room's tutor can DELETE shared notes.
create policy "shared_notes_delete_room_tutor" on shared_notes
  for delete to authenticated using (
    exists (
      select 1 from rooms r
      where r.id = room_id and r.tutor_id = auth.uid()
    )
  );

-- The room's tutor OR a joined student can SELECT shared notes.
create policy "shared_notes_select_tutor_or_member" on shared_notes
  for select to authenticated using (
    exists (
      select 1 from rooms r
      where r.id = shared_notes.room_id and r.tutor_id = auth.uid()
    )
    or exists (
      select 1 from room_members rm
      where rm.room_id = shared_notes.room_id and rm.student_id = auth.uid()
    )
  );

-- ============ Step 6: Mistake Vault ============

-- Tutors can read the name of students who joined their rooms (Save to Vault
-- student selector). Without this the profile join on room_members returns
-- null names for the tutor.
create policy "profiles_select_room_tutor" on profiles
  for select to authenticated using (
    exists (
      select 1 from room_members rm
      join rooms r on r.id = rm.room_id
      where rm.student_id = profiles.id and r.tutor_id = auth.uid()
    )
  );

-- Private Storage bucket for vault card images (never public).
insert into storage.buckets (id, name, public)
values ('vault-images', 'vault-images', false)
on conflict (id) do nothing;

-- Tutors can upload card images into vault-images/{roomId}/{cardId}.png.
-- The first folder path segment MUST be a room they own.
create policy "vault_images_insert_room_tutor" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'vault-images'
    and exists (
      select 1 from rooms r
      where r.id::text = (storage.foldername(name))[1]
        and r.tutor_id = auth.uid()
    )
  );

-- Students can read ONLY images referenced by their own vault cards.
create policy "vault_images_select_own_student" on storage.objects
  for select to authenticated using (
    bucket_id = 'vault-images'
    and exists (
      select 1 from vault_cards vc
      where vc.image_url = name and vc.student_id = auth.uid()
    )
  );

-- Tutors can delete images in rooms they own (e.g. rollback cleanup on insert failure).
create policy "vault_images_delete_room_tutor" on storage.objects
  for delete to authenticated using (
    bucket_id = 'vault-images'
    and exists (
      select 1 from rooms r
      where r.id::text = (storage.foldername(name))[1]
        and r.tutor_id = auth.uid()
    )
  );
