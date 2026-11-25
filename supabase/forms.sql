-- Forms: the form library, clients and each client's checklist.
-- Run once, after setup.sql: Supabase dashboard -> SQL Editor -> New query ->
-- paste this file -> Run. Safe to run again.
-- Everything here is team-only. Nothing is readable from the public website.

-- ---------- form library ----------
create table if not exists public.form_templates (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) > 0),
  audience   text not null default 'external' check (audience in ('external', 'internal')),
  stage      text not null default 'location' check (stage in ('location', 'install', 'other')),
  file_path  text not null,
  file_name  text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text default (auth.jwt() ->> 'email')
);

-- ---------- clients ----------
create table if not exists public.clients (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) > 0),
  location   text not null default '',
  archived   boolean not null default false,
  created_at timestamptz not null default now(),
  created_by text default (auth.jwt() ->> 'email')
);

-- ---------- checklist: one row per client and form ----------
create table if not exists public.client_forms (
  client_id   uuid not null references public.clients (id) on delete cascade,
  template_id uuid not null references public.form_templates (id) on delete cascade,
  sent_at     timestamptz,
  sent_by     text,
  done_at     timestamptz,
  done_by     text,
  skipped     boolean not null default false,
  primary key (client_id, template_id)
);

create or replace function public.touch_form_template()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.jwt() ->> 'email', new.updated_by);
  return new;
end;
$$;
drop trigger if exists form_templates_touch on public.form_templates;
create trigger form_templates_touch before update on public.form_templates
  for each row execute function public.touch_form_template();

-- ---------- access: team only ----------
alter table public.form_templates enable row level security;
alter table public.clients enable row level security;
alter table public.client_forms enable row level security;

drop policy if exists "Team manages forms" on public.form_templates;
create policy "Team manages forms" on public.form_templates
  for all to authenticated using (public.is_team()) with check (public.is_team());

drop policy if exists "Team manages clients" on public.clients;
create policy "Team manages clients" on public.clients
  for all to authenticated using (public.is_team()) with check (public.is_team());

drop policy if exists "Team manages checklists" on public.client_forms;
create policy "Team manages checklists" on public.client_forms
  for all to authenticated using (public.is_team()) with check (public.is_team());

revoke all on public.form_templates, public.clients, public.client_forms from anon;
grant select, insert, update, delete on public.form_templates, public.clients, public.client_forms to authenticated;

-- ---------- file storage (private) ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('forms', 'forms', false, 26214400)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;

drop policy if exists "Team can read form files" on storage.objects;
create policy "Team can read form files" on storage.objects
  for select to authenticated
  using (bucket_id = 'forms' and public.is_team());

drop policy if exists "Team can upload form files" on storage.objects;
create policy "Team can upload form files" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'forms' and public.is_team());

drop policy if exists "Team can change form files" on storage.objects;
create policy "Team can change form files" on storage.objects
  for update to authenticated
  using (bucket_id = 'forms' and public.is_team());

drop policy if exists "Team can delete form files" on storage.objects;
create policy "Team can delete form files" on storage.objects
  for delete to authenticated
  using (bucket_id = 'forms' and public.is_team());

notify pgrst, 'reload schema';
