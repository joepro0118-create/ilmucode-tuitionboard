-- TuitionBoard RLS & Storage Hardening Migration (idempotent)
-- Run in the Supabase SQL Editor on existing databases created with schema.sql.

-- 1. Security-definer helper for role checks without RLS recursion on profiles.
create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid();
$$;

-- 2. Prevent users from escalating their own profile role (e.g. student -> tutor).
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

-- 3. Require matching role on rooms & room_members inserts.
drop policy if exists "rooms_insert_own_tutor" on rooms;
create policy "rooms_insert_own_tutor" on rooms
  for insert to authenticated with check (
    tutor_id = auth.uid() and public.current_user_role() = 'tutor'
  );

drop policy if exists "room_members_insert_own_student" on room_members;
create policy "room_members_insert_own_student" on room_members
  for insert to authenticated with check (
    student_id = auth.uid() and public.current_user_role() = 'student'
  );

-- 4. Lock down board_strokes SELECT and INSERT to room tutor or joined member
--    (and block student inserts when rooms.locked = true).
drop policy if exists "board_strokes_select_authenticated" on board_strokes;
drop policy if exists "board_strokes_select_tutor_or_member" on board_strokes;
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

drop policy if exists "board_strokes_insert_authenticated" on board_strokes;
drop policy if exists "board_strokes_insert_unlocked_member_or_tutor" on board_strokes;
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

-- Index for deterministic paginated loading of room strokes.
create index if not exists idx_board_strokes_room_created
  on board_strokes (room_id, created_at, id);

-- 5. Allow room tutors to delete orphaned images if vault_cards insert rolls back.
drop policy if exists "vault_images_delete_room_tutor" on storage.objects;
create policy "vault_images_delete_room_tutor" on storage.objects
  for delete to authenticated using (
    bucket_id = 'vault-images'
    and exists (
      select 1 from rooms r
      where r.id::text = (storage.foldername(name))[1]
        and r.tutor_id = auth.uid()
    )
  );
