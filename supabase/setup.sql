-- Planazo · instalación completa en Supabase (pegar entero en SQL Editor y pulsar Run).

-- Planazo · esquema inicial (ciudad piloto: Madrid)
create extension if not exists pgcrypto;

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text,
  home_city text default 'Madrid',
  plan_tier text default 'free' check (plan_tier in ('free','premium')),
  created_at timestamptz default now()
);

create table public.places (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  category text,
  description text,
  address text,
  lat float8 not null,
  lng float8 not null,
  neighborhood text,
  price_level int check (price_level between 0 and 4),
  avg_cost_eur numeric,
  avg_duration_min int,
  opening_hours jsonb,
  indoor bool default false,
  tags text[] default '{}',
  external_url text,
  is_verified bool default false
);

create table public.preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users on delete cascade,
  date_range daterange,
  companions text,
  budget_pp numeric,
  pace text,
  interests text[],
  mood_text text,
  constraints jsonb,
  created_at timestamptz default now()
);

create table public.itineraries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users on delete cascade,
  preference_id uuid references public.preferences on delete set null,
  title text,
  plan_date date,
  total_cost numeric,
  status text default 'draft',
  share_slug text unique,
  is_public bool default false,
  created_at timestamptz default now()
);

create table public.itinerary_items (
  id uuid primary key default gen_random_uuid(),
  itinerary_id uuid not null references public.itineraries on delete cascade,
  place_id uuid references public.places,
  position int not null,
  day text default 'sat' check (day in ('sat','sun')), -- extensión: permite planes de sábado y domingo
  start_time time,
  end_time time,
  reason text,
  est_cost numeric,
  travel_min_from_prev int,
  verify_note text
);

create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  itinerary_id uuid references public.itineraries on delete cascade,
  role text check (role in ('user','assistant')),
  content text,
  created_at timestamptz default now()
);

create table public.geocode_cache (
  query text primary key,
  lat float8,
  lng float8,
  updated_at timestamptz default now()
);

create index on public.itinerary_items (itinerary_id, position);
create index on public.itineraries (user_id);

-- Perfil automático al registrarse
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name) values (new.id, split_part(new.email, '@', 1));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ===== RLS =====
alter table public.profiles enable row level security;
alter table public.places enable row level security;
alter table public.preferences enable row level security;
alter table public.itineraries enable row level security;
alter table public.itinerary_items enable row level security;
alter table public.chat_messages enable row level security;
alter table public.geocode_cache enable row level security;

create policy "perfil propio" on public.profiles for all using (auth.uid() = id) with check (auth.uid() = id);

create policy "places lectura pública" on public.places for select using (true);

create policy "preferencias propias" on public.preferences for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "itinerarios propios" on public.itineraries for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "itinerarios públicos por enlace" on public.itineraries for select
  using (is_public = true and share_slug is not null);

create policy "paradas de mis itinerarios" on public.itinerary_items for all
  using (exists (select 1 from public.itineraries i where i.id = itinerary_id and i.user_id = auth.uid()))
  with check (exists (select 1 from public.itineraries i where i.id = itinerary_id and i.user_id = auth.uid()));
create policy "paradas de itinerarios públicos" on public.itinerary_items for select
  using (exists (select 1 from public.itineraries i where i.id = itinerary_id and i.is_public = true));

create policy "chat de mis itinerarios" on public.chat_messages for all
  using (exists (select 1 from public.itineraries i where i.id = itinerary_id and i.user_id = auth.uid()))
  with check (exists (select 1 from public.itineraries i where i.id = itinerary_id and i.user_id = auth.uid()));

create policy "geocache lectura" on public.geocode_cache for select using (true);
create policy "geocache escritura autenticados" on public.geocode_cache for insert to authenticated with check (true);

-- Límite freemium: 3 planes guardados en Gratis (se aplica también en servidor)
create function public.enforce_free_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int; tier text;
begin
  select plan_tier into tier from public.profiles where id = new.user_id;
  select count(*) into n from public.itineraries where user_id = new.user_id and status = 'saved';
  if coalesce(tier,'free') = 'free' and new.status = 'saved' and n >= 3 then
    raise exception 'FREE_LIMIT' using hint = 'Plan Gratis: máximo 3 planes guardados';
  end if;
  return new;
end $$;
create trigger itineraries_free_limit before insert on public.itineraries
  for each row execute function public.enforce_free_limit();


-- Permisos explícitos para la API de datos (las reglas RLS siguen decidiendo qué filas ve cada uno).
grant usage on schema public to anon, authenticated;
grant select on public.places, public.geocode_cache to anon, authenticated;
grant insert on public.geocode_cache to authenticated;
grant select on public.itineraries, public.itinerary_items to anon;
grant select, insert, update, delete on public.profiles, public.preferences, public.itineraries, public.itinerary_items, public.chat_messages to authenticated;


-- Planazo · cuentas con email y contraseña: perfil protegido, borrado de cuenta y límite gratuito corregido.
-- Se puede ejecutar más de una vez.

-- 1) Perfil al registrarse: guarda el nombre que la persona escribe en el registro.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;

-- 2) Perfil: cada persona solo lee su perfil y solo puede cambiar su nombre y su ciudad.
--    plan_tier (gratis/premium) ya no se puede modificar desde la app: solo desde el servidor.
drop policy if exists "perfil propio" on public.profiles;
drop policy if exists "perfil propio lectura" on public.profiles;
drop policy if exists "perfil propio edición" on public.profiles;
create policy "perfil propio lectura" on public.profiles for select to authenticated using (auth.uid() = id);
create policy "perfil propio edición" on public.profiles for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);
revoke all on public.profiles from anon;
revoke insert, update, delete on public.profiles from authenticated;
grant select on public.profiles to authenticated;
grant update (display_name, home_city) on public.profiles to authenticated;
alter table public.profiles drop constraint if exists profiles_display_name_len;
alter table public.profiles add constraint profiles_display_name_len check (char_length(display_name) <= 60);

-- 3) Datos personales nunca visibles sin sesión (los planes compartidos siguen siendo públicos por enlace).
revoke all on public.preferences, public.chat_messages from anon;
revoke insert, update, delete on public.itineraries, public.itinerary_items, public.places, public.geocode_cache from anon;
revoke insert, update, delete on public.places from authenticated;

-- 4) Límite gratuito: contar solo planes nuevos (editar un plan ya guardado no debe chocar con el límite).
create or replace function public.enforce_free_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int; tier text;
begin
  if new.status <> 'saved' then return new; end if;
  if exists (select 1 from public.itineraries where id = new.id and status = 'saved') then return new; end if;
  select plan_tier into tier from public.profiles where id = new.user_id;
  select count(*) into n from public.itineraries where user_id = new.user_id and status = 'saved' and id <> new.id;
  if coalesce(tier, 'free') = 'free' and n >= 3 then
    raise exception 'FREE_LIMIT' using hint = 'Plan Gratis: máximo 3 planes guardados';
  end if;
  return new;
end $$;
drop trigger if exists itineraries_free_limit on public.itineraries;
create trigger itineraries_free_limit before insert or update of status on public.itineraries
  for each row execute function public.enforce_free_limit();

-- 5) Borrar mi cuenta: elimina el usuario y, en cascada, su perfil, preferencias y planes.
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED'; end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;


-- Planazo · 0004: roles (usuario, admin y admin principal) y revisión de seguridad.
-- Requiere 0001-0003. Se puede ejecutar más de una vez y no borra datos de nadie.
-- No contiene datos personales: el email del admin principal se configura aparte (README → "Administrador principal").

-- =====================================================================
-- 1. Esquema privado: la API de datos no lo expone (solo lo usan funciones seguras).
-- =====================================================================
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.settings (key text primary key, value text not null);
revoke all on private.settings from public, anon, authenticated;

-- =====================================================================
-- 2. Roles: 'user' (por defecto), 'admin' y 'owner' (admin principal, solo uno).
--    Nadie puede cambiarse el rol desde la app: solo con las funciones de admin de abajo.
-- =====================================================================
alter table public.profiles add column if not exists role text not null default 'user';
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('user', 'admin', 'owner'));
create unique index if not exists profiles_single_owner on public.profiles ((true)) where role = 'owner';

-- Perfiles que falten (cuentas creadas antes de que existiera el disparador de registro).
insert into public.profiles (id, display_name)
select u.id, left(coalesce(nullif(trim(u.raw_user_meta_data ->> 'display_name'), ''), split_part(u.email, '@', 1)), 60)
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id);

-- Registro de acciones de administración (quién cambió qué y cuándo). Solo lo leen los admins.
create table if not exists public.admin_audit (
  id bigint generated always as identity primary key,
  actor_id uuid references auth.users on delete set null,
  action text not null,
  target_id uuid,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists admin_audit_created_idx on public.admin_audit (created_at desc);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and role in ('admin', 'owner'))
$$;

-- =====================================================================
-- 3. Registro de cuentas: nombre limitado a 60 caracteres (un nombre largo ya no rompe el alta).
-- =====================================================================
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), split_part(new.email, '@', 1)), 60))
  on conflict (id) do nothing;
  return new;
end $$;

-- =====================================================================
-- 4. Admin principal: solo se asigna ejecutando a mano private.apply_principal_admin() en el SQL Editor,
--    a la cuenta cuyo email esté en private.settings y con ese email ya verificado.
--    Nada se asigna solo al registrarse, y si ya hay un admin principal no se le puede quitar el rol
--    (para cambiarlo hay que hacerlo a propósito desde el SQL Editor, ver README).
-- =====================================================================
create or replace function private.apply_principal_admin() returns void
language plpgsql security definer set search_path = '' as $$
declare target_email text; target uuid;
begin
  select lower(trim(value)) into target_email from private.settings where key = 'principal_admin_email';
  if coalesce(target_email, '') = '' then return; end if;
  select id into target from auth.users where lower(email) = target_email and email_confirmed_at is not null;
  if target is null then return; end if;
  if exists (select 1 from public.profiles where role = 'owner') then return; end if;
  insert into public.profiles (id, display_name, role) values (target, split_part(target_email, '@', 1), 'owner')
    on conflict (id) do update set role = 'owner';
  insert into public.admin_audit (actor_id, action, target_id) values (null, 'principal_admin', target);
end $$;

-- Versión anterior de este archivo: asignaba el rol sola al verificar el email. Se quita.
drop trigger if exists on_auth_user_role on auth.users;
drop function if exists private.on_auth_user_change();

-- =====================================================================
-- 5. Funciones de administración (comprueban el rol dentro; la app solo enseña el panel a admins).
-- =====================================================================
create or replace function public.admin_list_users()
returns table (id uuid, email text, display_name text, role text, plan_tier text, created_at timestamptz,
               last_sign_in_at timestamptz, email_confirmed boolean, saved_plans int, shared_plans int)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if not public.is_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return query
  select u.id, u.email::text, p.display_name, coalesce(p.role, 'user'), coalesce(p.plan_tier, 'free'), u.created_at,
         u.last_sign_in_at, u.email_confirmed_at is not null,
         (select count(*)::int from public.itineraries i where i.user_id = u.id and i.status = 'saved'),
         (select count(*)::int from public.itineraries i where i.user_id = u.id and i.is_public)
  from auth.users u left join public.profiles p on p.id = u.id
  order by u.created_at desc
  limit 1000;
end $$;

create or replace function public.admin_set_plan(target_user uuid, new_tier text) returns void
language plpgsql security definer set search_path = '' as $$
declare old_tier text;
begin
  if not public.is_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if new_tier is null or new_tier not in ('free', 'premium') then raise exception 'INVALID_VALUE' using errcode = '22023'; end if;
  select plan_tier into old_tier from public.profiles where id = target_user for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if old_tier is distinct from new_tier then
    update public.profiles set plan_tier = new_tier where id = target_user;
    insert into public.admin_audit (actor_id, action, target_id, detail)
    values (auth.uid(), 'set_plan', target_user, jsonb_build_object('from', old_tier, 'to', new_tier));
  end if;
end $$;

-- Solo el admin principal nombra o quita admins. Nadie puede cambiar su propio rol ni el del admin principal.
create or replace function public.admin_set_role(target_user uuid, new_role text) returns void
language plpgsql security definer set search_path = '' as $$
declare old_role text;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'owner') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  if new_role is null or new_role not in ('user', 'admin') then raise exception 'INVALID_VALUE' using errcode = '22023'; end if;
  if target_user = auth.uid() then raise exception 'CANNOT_CHANGE_SELF' using errcode = '42501'; end if;
  select role into old_role from public.profiles where id = target_user for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if old_role = 'owner' then raise exception 'CANNOT_CHANGE_OWNER' using errcode = '42501'; end if;
  if new_role = 'admin' and not exists (select 1 from auth.users where id = target_user and email_confirmed_at is not null) then
    raise exception 'EMAIL_NOT_CONFIRMED' using errcode = '42501';
  end if;
  if old_role is distinct from new_role then
    update public.profiles set role = new_role where id = target_user;
    insert into public.admin_audit (actor_id, action, target_id, detail)
    values (auth.uid(), 'set_role', target_user, jsonb_build_object('from', old_role, 'to', new_role));
  end if;
end $$;

-- Borrar mi cuenta: el admin principal no puede borrarse desde la app (se quedaría el proyecto sin dueño).
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED' using errcode = '42501'; end if;
  if exists (select 1 from public.profiles where id = auth.uid() and role = 'owner') then
    raise exception 'OWNER_CANNOT_DELETE' using errcode = '42501';
  end if;
  delete from auth.users where id = auth.uid();
end $$;

-- =====================================================================
-- 6. Planes compartidos: antes cualquiera podía LISTAR todos los planes públicos (y el id de su autor).
--    Ahora solo se abre un plan sabiendo su enlace, y solo con los datos que enseña la página.
-- =====================================================================
create or replace function public.get_shared_plan(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', i.id, 'title', i.title, 'created_at', i.created_at, 'share_slug', i.share_slug,
    'day', coalesce(pr.constraints ->> 'day', 'sat'), 'budget', pr.budget_pp,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'place_id', it.place_id, 'position', it.position, 'day', it.day, 'start_time', it.start_time, 'end_time', it.end_time,
        'reason', it.reason, 'est_cost', it.est_cost, 'travel_min_from_prev', it.travel_min_from_prev, 'verify_note', it.verify_note
      ) order by it.position)
      from public.itinerary_items it where it.itinerary_id = i.id), '[]'::jsonb))
  from public.itineraries i
  left join public.preferences pr on pr.id = i.preference_id
  where i.share_slug = p_slug and i.is_public and i.status = 'saved'
$$;

-- =====================================================================
-- 7. Límites en servidor: plan Gratis (3 guardados; premium y admins sin límite) y topes anti-abuso.
-- =====================================================================
create or replace function public.enforce_free_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n int; tier text; r text;
begin
  perform pg_advisory_xact_lock(hashtextextended('pz_itin:' || new.user_id::text, 0));
  if tg_op = 'INSERT' and (select count(*) from public.itineraries where user_id = new.user_id and id <> new.id) >= 200 then
    raise exception 'ROW_LIMIT' using hint = 'Máximo 200 planes por cuenta';
  end if;
  if new.status <> 'saved' then return new; end if;
  if exists (select 1 from public.itineraries where id = new.id and status = 'saved') then return new; end if;
  select plan_tier, role into tier, r from public.profiles where id = new.user_id;
  if coalesce(tier, 'free') <> 'free' or r in ('admin', 'owner') then return new; end if;
  select count(*) into n from public.itineraries where user_id = new.user_id and status = 'saved' and id <> new.id;
  if n >= 3 then raise exception 'FREE_LIMIT' using hint = 'Plan Gratis: máximo 3 planes guardados'; end if;
  return new;
end $$;
drop trigger if exists itineraries_free_limit on public.itineraries;
create trigger itineraries_free_limit before insert or update of status on public.itineraries
  for each row execute function public.enforce_free_limit();

create or replace function private.cap_preferences() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.preferences where user_id = new.user_id) >= 300 then
    raise exception 'ROW_LIMIT' using hint = 'Demasiadas preferencias guardadas';
  end if;
  return new;
end $$;
drop trigger if exists preferences_cap on public.preferences;
create trigger preferences_cap before insert on public.preferences for each row execute function private.cap_preferences();

create or replace function private.cap_items() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.itinerary_items where itinerary_id = new.itinerary_id) >= 60 then
    raise exception 'ROW_LIMIT' using hint = 'Máximo 60 paradas por plan';
  end if;
  return new;
end $$;
drop trigger if exists itinerary_items_cap on public.itinerary_items;
create trigger itinerary_items_cap before insert on public.itinerary_items for each row execute function private.cap_items();

-- Al borrar un plan (o al volver a guardarlo) se borran sus preferencias antiguas: no quedan datos sueltos.
create or replace function private.cleanup_preference() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.preference_id is not null and (tg_op = 'DELETE' or new.preference_id is distinct from old.preference_id) then
    delete from public.preferences p
    where p.id = old.preference_id and p.user_id = old.user_id
      and not exists (select 1 from public.itineraries i where i.preference_id = old.preference_id and i.id <> old.id);
  end if;
  return null;
end $$;
drop trigger if exists itineraries_cleanup_preference on public.itineraries;
create trigger itineraries_cleanup_preference after delete or update of preference_id on public.itineraries
  for each row execute function private.cleanup_preference();

-- Preferencias sueltas que ya existían (de planes re-guardados o borrados).
delete from public.preferences p where not exists (select 1 from public.itineraries i where i.preference_id = p.id);

-- =====================================================================
-- 8. Validación de datos (NOT VALID: se aplica a lo nuevo sin bloquear filas antiguas).
-- =====================================================================
alter table public.profiles drop constraint if exists profiles_home_city_len,
  add constraint profiles_home_city_len check (char_length(home_city) <= 60) not valid;

alter table public.itineraries
  drop constraint if exists itineraries_status_check,
  drop constraint if exists itineraries_title_len,
  drop constraint if exists itineraries_slug_format,
  drop constraint if exists itineraries_public_needs_slug,
  drop constraint if exists itineraries_cost_range,
  add constraint itineraries_status_check check (status in ('draft', 'saved')) not valid,
  add constraint itineraries_title_len check (char_length(title) <= 120) not valid,
  add constraint itineraries_slug_format check (share_slug ~ '^[a-z0-9]{6,40}$') not valid,
  add constraint itineraries_public_needs_slug check (not is_public or share_slug is not null) not valid,
  add constraint itineraries_cost_range check (total_cost between 0 and 100000) not valid;

alter table public.itinerary_items
  drop constraint if exists items_position_range,
  drop constraint if exists items_text_len,
  drop constraint if exists items_numbers_range,
  add constraint items_position_range check (position between 0 and 99) not valid,
  add constraint items_text_len check (char_length(reason) <= 500 and char_length(verify_note) <= 300) not valid,
  add constraint items_numbers_range check (est_cost between 0 and 10000 and travel_min_from_prev between 0 and 600) not valid;

alter table public.preferences
  drop constraint if exists preferences_text_len,
  drop constraint if exists preferences_numbers_range,
  add constraint preferences_text_len check (
    char_length(mood_text) <= 1000 and char_length(companions) <= 40 and char_length(pace) <= 40
    and cardinality(interests) <= 20 and pg_column_size(constraints) <= 4000) not valid,
  add constraint preferences_numbers_range check (budget_pp between 0 and 100000) not valid;

alter table public.chat_messages drop constraint if exists chat_content_len,
  add constraint chat_content_len check (char_length(content) <= 4000) not valid;

-- La caché de direcciones es compartida: solo admite búsquedas cortas y coordenadas dentro de la Comunidad de Madrid.
alter table public.geocode_cache
  drop constraint if exists geocode_query_len,
  drop constraint if exists geocode_in_madrid,
  add constraint geocode_query_len check (char_length(query) between 1 and 200) not valid,
  add constraint geocode_in_madrid check (lat between 39.8 and 41.2 and lng between -4.7 and -2.9) not valid;

create index if not exists preferences_user_idx on public.preferences (user_id);
create index if not exists itineraries_preference_idx on public.itineraries (preference_id);
create index if not exists chat_messages_itinerary_idx on public.chat_messages (itinerary_id);

-- =====================================================================
-- 9. Reglas RLS: se rehacen todas desde cero para que el estado sea conocido.
-- =====================================================================
alter table public.profiles enable row level security;
alter table public.places enable row level security;
alter table public.preferences enable row level security;
alter table public.itineraries enable row level security;
alter table public.itinerary_items enable row level security;
alter table public.chat_messages enable row level security;
alter table public.geocode_cache enable row level security;
alter table public.admin_audit enable row level security;

do $$
declare r record;
begin
  for r in select policyname, tablename from pg_policies where schemaname = 'public'
    and tablename in ('profiles', 'places', 'preferences', 'itineraries', 'itinerary_items', 'chat_messages', 'geocode_cache', 'admin_audit')
  loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- Perfil: cada persona ve y edita solo el suyo (y solo nombre y ciudad, ver permisos abajo).
create policy "perfil: ver el mío" on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy "perfil: editar el mío" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- Catálogo de sitios: lectura pública. Nadie lo modifica desde la app.
create policy "sitios: lectura pública" on public.places for select to anon, authenticated using (true);

-- Preferencias: solo las mías.
create policy "preferencias: ver las mías" on public.preferences for select to authenticated using (user_id = (select auth.uid()));
create policy "preferencias: crear las mías" on public.preferences for insert to authenticated with check (user_id = (select auth.uid()));

-- Planes: solo los míos, y solo enlazados a preferencias mías.
create policy "planes: ver los míos" on public.itineraries for select to authenticated using (user_id = (select auth.uid()));
create policy "planes: crear los míos" on public.itineraries for insert to authenticated with check (
  user_id = (select auth.uid())
  and (preference_id is null or exists (select 1 from public.preferences p where p.id = preference_id and p.user_id = (select auth.uid()))));
create policy "planes: editar los míos" on public.itineraries for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and (preference_id is null or exists (select 1 from public.preferences p where p.id = preference_id and p.user_id = (select auth.uid()))));
create policy "planes: borrar los míos" on public.itineraries for delete to authenticated using (user_id = (select auth.uid()));

-- Paradas: solo las de mis planes.
create policy "paradas: ver las mías" on public.itinerary_items for select to authenticated
  using (exists (select 1 from public.itineraries i where i.id = itinerary_id and i.user_id = (select auth.uid())));
create policy "paradas: crear en mis planes" on public.itinerary_items for insert to authenticated
  with check (exists (select 1 from public.itineraries i where i.id = itinerary_id and i.user_id = (select auth.uid())));
create policy "paradas: borrar de mis planes" on public.itinerary_items for delete to authenticated
  using (exists (select 1 from public.itineraries i where i.id = itinerary_id and i.user_id = (select auth.uid())));

-- Chat: la app no lo usa todavía. RLS activado y sin reglas = nadie entra.

-- Caché de direcciones: lectura pública; añadir solo con sesión (no se puede editar ni borrar lo de otros).
create policy "geocache: lectura" on public.geocode_cache for select to anon, authenticated using (true);
create policy "geocache: añadir con sesión" on public.geocode_cache for insert to authenticated with check (true);

-- Auditoría: solo admins.
create policy "auditoría: solo admins" on public.admin_audit for select to authenticated using ((select public.is_admin()));

-- =====================================================================
-- 10. Permisos de la API de datos: se quitan todos y se dan solo los que usa la app.
-- =====================================================================
revoke all on public.profiles, public.places, public.preferences, public.itineraries, public.itinerary_items,
  public.chat_messages, public.geocode_cache, public.admin_audit from anon, authenticated;
revoke all on sequence public.admin_audit_id_seq from anon, authenticated;

grant select on public.places, public.geocode_cache to anon, authenticated;
grant insert on public.geocode_cache to authenticated;
grant select on public.profiles to authenticated;
grant update (display_name, home_city) on public.profiles to authenticated;
grant select, insert on public.preferences to authenticated;
grant select, insert, update, delete on public.itineraries to authenticated;
grant select, insert, delete on public.itinerary_items to authenticated;
grant select on public.admin_audit to authenticated;

-- Funciones: nadie las ejecuta salvo las que la app necesita.
revoke all on function public.handle_new_user(), public.enforce_free_limit(), public.is_admin(), public.admin_list_users(),
  public.admin_set_plan(uuid, text), public.admin_set_role(uuid, text), public.delete_my_account(), public.get_shared_plan(text)
  from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;

grant execute on function public.get_shared_plan(text) to anon, authenticated;
grant execute on function public.is_admin(), public.delete_my_account(), public.admin_list_users(),
  public.admin_set_plan(uuid, text), public.admin_set_role(uuid, text) to authenticated;

-- Si el email del admin principal ya está configurado, se aplica ahora.
select private.apply_principal_admin();


-- Planazo · 0005: límite de uso del chat con Pinazo (agente conversacional con IA).
-- Requiere 0001-0004. Se puede ejecutar más de una vez y no borra datos de nadie.
-- Cada persona tiene un cupo diario de mensajes a la IA: Gratis 30, Premium 150 (admins sin límite práctico).
-- La Edge Function pinazo-chat llama a consume_ai_quota() antes de cada mensaje; si se agota, la app sigue
-- respondiendo con el asistente básico (sin IA) hasta el día siguiente.

create table if not exists private.ai_usage (
  user_id uuid not null references auth.users on delete cascade,
  day date not null default (now() at time zone 'Europe/Madrid')::date,
  kind text not null default 'chat',
  count int not null default 0,
  primary key (user_id, day, kind)
);
revoke all on private.ai_usage from public, anon, authenticated;

-- Suma un uso y dice si estaba permitido. Solo para la persona con sesión (auth.uid()): no acepta otro usuario.
create or replace function public.consume_ai_quota(p_kind text default 'chat') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  tier text; r text; lim int; used int;
  today date := (now() at time zone 'Europe/Madrid')::date;
begin
  if uid is null then raise exception 'LOGIN_REQUIRED' using errcode = '28000'; end if;
  if p_kind is null or p_kind not in ('chat') then raise exception 'INVALID_VALUE' using errcode = '22023'; end if;
  select plan_tier, role into tier, r from public.profiles where id = uid;
  lim := case when r in ('admin', 'owner') then 1000 when coalesce(tier, 'free') = 'premium' then 150 else 30 end;

  insert into private.ai_usage as u (user_id, day, kind, count) values (uid, today, p_kind, 1)
  on conflict (user_id, day, kind) do update set count = u.count + 1 where u.count < lim
  returning u.count into used;

  if used is null then
    return jsonb_build_object('allowed', false, 'limit', lim, 'remaining', 0);
  end if;
  return jsonb_build_object('allowed', true, 'limit', lim, 'remaining', greatest(lim - used, 0));
end $$;
revoke all on function public.consume_ai_quota(text) from public, anon;
grant execute on function public.consume_ai_quota(text) to authenticated;

-- Limpieza: los contadores de más de 30 días no sirven para nada.
delete from private.ai_usage where day < (now() at time zone 'Europe/Madrid')::date - 30;


-- Planazo · 0006: reseñas de sitios (Fase 1).
-- Requiere 0001-0005. Se puede ejecutar más de una vez y no borra datos de nadie.
--
-- Cómo funciona:
-- - Cada persona con sesión (y el email verificado) puede valorar un sitio una vez: estrellas 1-5, chips y un texto corto.
--   Si vuelve a valorarlo, se actualiza su reseña (durante 7 días desde que la escribió).
-- - "Visita verificada" la calcula el servidor: el sitio estaba en un plan guardado suyo con fecha de hoy o anterior.
--   El cliente no puede falsearla ni cambiar el estado de moderación.
-- - Los textos con enlaces o insultos quedan "pendientes" (no cuentan ni se muestran) hasta que un admin los revise.
-- - Las medias públicas están en public.place_ratings (media bayesiana: pocas reseñas no disparan la nota).
--   Nadie puede leer las reseñas de otros con su autor: solo las suyas (y los admins, para moderar).

-- =====================================================================
-- 1. Tablas
-- =====================================================================
create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  place_id uuid not null references public.places on delete cascade,
  itinerary_id uuid references public.itineraries on delete set null,
  rating smallint not null check (rating between 1 and 5),
  tags text[] not null default '{}',
  body text,
  verified boolean not null default false,
  status text not null default 'published' check (status in ('published', 'pending', 'hidden')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, place_id)
);
alter table public.reviews
  drop constraint if exists reviews_body_len,
  drop constraint if exists reviews_tags_valid,
  add constraint reviews_body_len check (body is null or char_length(body) <= 500),
  add constraint reviews_tags_valid check (
    cardinality(tags) <= 5
    and tags <@ array['vistas', 'ambiente', 'ninos', 'tranquilo', 'calidad-precio', 'repetiria', 'colas', 'caro', 'ruido']::text[]);
create index if not exists reviews_place_idx on public.reviews (place_id) where status = 'published';
create index if not exists reviews_user_created_idx on public.reviews (user_id, created_at desc);
create index if not exists reviews_pending_idx on public.reviews (created_at) where status = 'pending';

-- Medias por sitio (solo reseñas publicadas). Las mantiene un disparador; la app solo las lee.
create table if not exists public.place_ratings (
  place_id uuid primary key references public.places on delete cascade,
  n int not null default 0,
  avg numeric(3, 2) not null default 0,
  bayes numeric(3, 2) not null default 0,
  verified_n int not null default 0,
  tag_counts jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

-- =====================================================================
-- 2. Reglas al escribir (servidor): autor, verificación, moderación, límites y ventana de edición.
-- =====================================================================
create or replace function private.review_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  today date := (now() at time zone 'Europe/Madrid')::date;
  clean text;
begin
  -- Moderación desde admin_set_review_status: solo cambia el estado.
  if tg_op = 'UPDATE' and current_setting('pz.moderating', true) = 'on' then
    new.updated_at := now();
    return new;
  end if;
  -- Desde el SQL Editor (sin sesión) se permite todo: es el propietario de la base de datos.
  if uid is not null then
    if tg_op = 'INSERT' then
      new.user_id := uid;
      if not exists (select 1 from auth.users where id = uid and email_confirmed_at is not null) then
        raise exception 'EMAIL_NOT_CONFIRMED' using errcode = '42501', hint = 'Verifica tu email para poder valorar';
      end if;
      perform pg_advisory_xact_lock(hashtextextended('pz_review:' || uid::text, 0));
      if (select count(*) from public.reviews where user_id = uid and created_at > now() - interval '24 hours') >= 20 then
        raise exception 'REVIEW_RATE_LIMIT' using errcode = '54000', hint = 'Máximo 20 reseñas al día';
      end if;
      if (select count(*) from public.reviews where user_id = uid) >= 2000 then
        raise exception 'ROW_LIMIT' using hint = 'Demasiadas reseñas en la cuenta';
      end if;
      new.created_at := now();
    else
      if old.user_id <> uid then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
      if old.created_at < now() - interval '7 days' then
        raise exception 'REVIEW_LOCKED' using errcode = '42501', hint = 'Las reseñas se pueden editar durante 7 días';
      end if;
      new.user_id := old.user_id; new.place_id := old.place_id; new.created_at := old.created_at;
    end if;

    -- Un plan enlazado tiene que ser de quien escribe.
    if new.itinerary_id is not null and not exists (select 1 from public.itineraries where id = new.itinerary_id and user_id = uid) then
      new.itinerary_id := null;
    end if;

    -- Visita verificada: el sitio estaba en un plan guardado suyo con fecha de hoy o anterior.
    new.verified := exists (
      select 1 from public.itinerary_items it join public.itineraries i on i.id = it.itinerary_id
      where i.user_id = uid and i.status = 'saved' and it.place_id = new.place_id and i.plan_date <= today);

    -- Moderación automática: textos con enlaces, datos de contacto o insultos quedan pendientes de revisión.
    new.body := nullif(btrim(new.body), '');
    new.tags := coalesce((select array_agg(distinct t) from unnest(new.tags) t), '{}');
    clean := lower(coalesce(new.body, ''));
    if clean ~ '(https?://|www\.|\.com\b|\.es\b|@[a-z0-9_]{3,}|\d{3}[ .-]?\d{3}[ .-]?\d{3})'
       or clean ~ '\m(gilipollas|cabr[oó]n(es)?|hijos? de puta|puta|put[oa]s|mierda|idiota|imb[eé]cil|subnormal|maric[oó]n|zorra|capullo)\M' then
      new.status := 'pending';
    else
      new.status := case when tg_op = 'UPDATE' and old.status = 'hidden' then 'hidden' else 'published' end;
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists reviews_before_write on public.reviews;
create trigger reviews_before_write before insert or update on public.reviews
  for each row execute function private.review_before_write();

-- Recalcula la media de un sitio. Bayesiana con 5 votos "previos" de 3,8: un sitio con una sola reseña de 5★
-- no supera a otro con 40 reseñas de 4,6★.
create or replace function private.refresh_place_rating(p_place uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare n int; s numeric; v int; tc jsonb;
begin
  select count(*), coalesce(sum(rating), 0), count(*) filter (where verified)
    into n, s, v from public.reviews where place_id = p_place and status = 'published';
  if n = 0 then delete from public.place_ratings where place_id = p_place; return; end if;
  select coalesce(jsonb_object_agg(t, c), '{}') into tc from (
    select t, count(*) c from public.reviews r, unnest(r.tags) t
    where r.place_id = p_place and r.status = 'published' group by t) x;
  insert into public.place_ratings as pr (place_id, n, avg, bayes, verified_n, tag_counts, updated_at)
  values (p_place, n, round(s / n, 2), round((5 * 3.8 + s) / (5 + n), 2), v, tc, now())
  on conflict (place_id) do update set n = excluded.n, avg = excluded.avg, bayes = excluded.bayes,
    verified_n = excluded.verified_n, tag_counts = excluded.tag_counts, updated_at = now();
end $$;

create or replace function private.review_after_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op <> 'INSERT' then perform private.refresh_place_rating(old.place_id); end if;
  if tg_op <> 'DELETE' and (tg_op = 'INSERT' or new.place_id <> old.place_id) then perform private.refresh_place_rating(new.place_id); end if;
  return null;
end $$;
drop trigger if exists reviews_after_write on public.reviews;
create trigger reviews_after_write after insert or update or delete on public.reviews
  for each row execute function private.review_after_write();

-- =====================================================================
-- 3. Moderación (solo admins), con registro en admin_audit.
-- =====================================================================
create or replace function public.admin_set_review_status(p_review uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare old_status text; uid uuid := auth.uid();
begin
  if not public.is_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if p_status is null or p_status not in ('published', 'hidden') then raise exception 'INVALID_VALUE' using errcode = '22023'; end if;
  select status into old_status from public.reviews where id = p_review for update;
  if old_status is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if old_status is distinct from p_status then
    -- Marca de esta transacción para que el disparador deje cambiar el estado (los clientes no pueden ponerla).
    perform set_config('pz.moderating', 'on', true);
    update public.reviews set status = p_status where id = p_review;
    perform set_config('pz.moderating', 'off', true);
    insert into public.admin_audit (actor_id, action, target_id, detail)
      values (uid, 'review_status', p_review, jsonb_build_object('from', old_status, 'to', p_status));
  end if;
end $$;

-- =====================================================================
-- 4. RLS y permisos
-- =====================================================================
alter table public.reviews enable row level security;
alter table public.place_ratings enable row level security;

drop policy if exists "reseñas: ver las mías" on public.reviews;
drop policy if exists "reseñas: admins ven todas" on public.reviews;
drop policy if exists "reseñas: crear las mías" on public.reviews;
drop policy if exists "reseñas: editar las mías" on public.reviews;
drop policy if exists "reseñas: borrar las mías" on public.reviews;
drop policy if exists "medias: lectura pública" on public.place_ratings;

create policy "reseñas: ver las mías" on public.reviews for select to authenticated using (user_id = (select auth.uid()));
create policy "reseñas: admins ven todas" on public.reviews for select to authenticated using ((select public.is_admin()));
create policy "reseñas: crear las mías" on public.reviews for insert to authenticated with check (user_id = (select auth.uid()));
create policy "reseñas: editar las mías" on public.reviews for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "reseñas: borrar las mías" on public.reviews for delete to authenticated using (user_id = (select auth.uid()));
create policy "medias: lectura pública" on public.place_ratings for select to anon, authenticated using (true);

revoke all on public.reviews, public.place_ratings from anon, authenticated;
grant select on public.place_ratings to anon, authenticated;
grant select, delete on public.reviews to authenticated;
grant insert (place_id, itinerary_id, rating, tags, body) on public.reviews to authenticated;
grant update (itinerary_id, rating, tags, body) on public.reviews to authenticated;

revoke all on function public.admin_set_review_status(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_set_review_status(uuid, text) to authenticated;
revoke all on all functions in schema private from public, anon, authenticated;


-- Planazo · 0007: reseñas, Fase 2 (comunidad y gamificación).
-- Requiere 0001-0006. Se puede ejecutar más de una vez y no borra datos de nadie.
--
-- - Votos «útil» y denuncias de reseñas (una por persona y reseña; nunca sobre las tuyas).
-- - Con 3 denuncias de personas distintas, la reseña pasa a «pendiente» y no cuenta hasta que un admin la revise.
-- - Reseñas públicas sin autor: solo se ve el nivel de quien la escribió (Explorador/a, Planazero…), nunca su nombre ni su id.
-- - Puntos (se calculan, no se guardan): 10 por reseña publicada, +10 con comentario de 20 caracteres o más,
--   +10 si la visita está verificada y +2 por cada voto «útil» recibido. Se premia contribuir, nunca opinar bien.
-- - Cola de moderación para admins.

-- =====================================================================
-- 1. Tablas
-- =====================================================================
create table if not exists public.review_votes (
  review_id uuid not null references public.reviews on delete cascade,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  created_at timestamptz not null default now(),
  primary key (review_id, user_id)
);
create index if not exists review_votes_user_idx on public.review_votes (user_id, created_at desc);

create table if not exists public.review_reports (
  review_id uuid not null references public.reviews on delete cascade,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  reason text not null default 'otro' check (reason in ('spam', 'ofensivo', 'falso', 'otro')),
  created_at timestamptz not null default now(),
  primary key (review_id, user_id)
);
create index if not exists review_reports_user_idx on public.review_reports (user_id, created_at desc);

-- =====================================================================
-- 2. Reglas al escribir
-- =====================================================================
create or replace function private.review_reaction_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); author uuid; st text; n int;
begin
  if uid is null then return new; end if; -- SQL Editor
  new.user_id := uid;
  new.created_at := now();
  if not exists (select 1 from auth.users where id = uid and email_confirmed_at is not null) then
    raise exception 'EMAIL_NOT_CONFIRMED' using errcode = '42501';
  end if;
  select user_id, status into author, st from public.reviews where id = new.review_id;
  if author is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if author = uid then raise exception 'OWN_REVIEW' using errcode = '42501'; end if;
  if st <> 'published' then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform pg_advisory_xact_lock(hashtextextended('pz_react:' || uid::text, 0));
  if tg_table_name = 'review_votes' then
    select count(*) into n from public.review_votes where user_id = uid and created_at > now() - interval '24 hours';
    if n >= 100 then raise exception 'REVIEW_RATE_LIMIT' using errcode = '54000'; end if;
  else
    select count(*) into n from public.review_reports where user_id = uid and created_at > now() - interval '24 hours';
    if n >= 20 then raise exception 'REVIEW_RATE_LIMIT' using errcode = '54000'; end if;
  end if;
  return new;
end $$;
drop trigger if exists review_votes_before on public.review_votes;
create trigger review_votes_before before insert on public.review_votes for each row execute function private.review_reaction_before();
drop trigger if exists review_reports_before on public.review_reports;
create trigger review_reports_before before insert on public.review_reports for each row execute function private.review_reaction_before();

-- Tres denuncias de personas distintas: la reseña queda pendiente de revisión (deja de contar en la media).
create or replace function private.review_report_after() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.review_reports where review_id = new.review_id) >= 3
     and exists (select 1 from public.reviews where id = new.review_id and status = 'published') then
    perform set_config('pz.moderating', 'on', true);
    update public.reviews set status = 'pending' where id = new.review_id;
    perform set_config('pz.moderating', 'off', true);
  end if;
  return null;
end $$;
drop trigger if exists review_reports_after on public.review_reports;
create trigger review_reports_after after insert on public.review_reports for each row execute function private.review_report_after();

-- =====================================================================
-- 3. Puntos y niveles (misma fórmula que src/lib/gamification.ts)
-- =====================================================================
create or replace function private.user_points(p_user uuid) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(10
    + case when char_length(coalesce(r.body, '')) >= 20 then 10 else 0 end
    + case when r.verified then 10 else 0 end
    + 2 * (select count(*) from public.review_votes v where v.review_id = r.id)), 0)::int
  from public.reviews r where r.user_id = p_user and r.status = 'published'
$$;

create or replace function private.level_name(p_points int) returns text
language sql immutable set search_path = '' as $$
  select case when p_points >= 400 then 'Leyenda de Madrid' when p_points >= 150 then 'Guía de barrio'
              when p_points >= 50 then 'Planazero' else 'Explorador/a' end
$$;

-- Mi progreso: puntos y votos «útil» recibidos (el resto lo calcula la app con mis reseñas).
create or replace function public.get_my_progress() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when auth.uid() is null then null else jsonb_build_object(
    'points', private.user_points(auth.uid()),
    'helpful_received', (select count(*) from public.review_votes v join public.reviews r on r.id = v.review_id
                         where r.user_id = auth.uid() and r.status = 'published')) end
$$;

-- =====================================================================
-- 4. Reseñas públicas de un sitio, sin autor (solo su nivel)
-- =====================================================================
create or replace function public.get_place_reviews(p_place uuid, p_limit int default 20) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x order by x.helpful desc, x.verified desc, x.created_at desc), '[]'::jsonb) from (
    select r.id, r.rating, r.tags, r.body, r.verified, r.created_at,
      private.level_name(private.user_points(r.user_id)) as level,
      (select count(*) from public.review_votes v where v.review_id = r.id)::int as helpful,
      exists (select 1 from public.review_votes v where v.review_id = r.id and v.user_id = auth.uid()) as voted,
      exists (select 1 from public.review_reports rp where rp.review_id = r.id and rp.user_id = auth.uid()) as reported,
      coalesce(r.user_id = auth.uid(), false) as mine
    from public.reviews r
    where r.place_id = p_place and r.status = 'published'
    order by (select count(*) from public.review_votes v where v.review_id = r.id) desc, r.verified desc, r.created_at desc
    limit least(greatest(coalesce(p_limit, 20), 1), 50)
  ) x
$$;

-- =====================================================================
-- 5. Cola de moderación (solo admins): pendientes y publicadas con alguna denuncia.
-- =====================================================================
create or replace function public.admin_review_queue() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(x order by x.status = 'pending' desc, x.reports desc, x.created_at), '[]'::jsonb) from (
    select r.id, r.place_id, r.rating, r.tags, r.body, r.status, r.verified, r.created_at,
      (select count(*) from public.review_reports rp where rp.review_id = r.id)::int as reports,
      coalesce((select array_agg(distinct rp.reason) from public.review_reports rp where rp.review_id = r.id), '{}') as reasons
    from public.reviews r
    where r.status = 'pending' or (r.status = 'published' and exists (select 1 from public.review_reports rp where rp.review_id = r.id))
    order by r.created_at limit 100) x);
end $$;

-- Al publicar una reseña revisada se borran sus denuncias (si no, volvería a la cola con la siguiente).
create or replace function public.admin_set_review_status(p_review uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare old_status text; uid uuid := auth.uid();
begin
  if not public.is_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if p_status is null or p_status not in ('published', 'hidden') then raise exception 'INVALID_VALUE' using errcode = '22023'; end if;
  select status into old_status from public.reviews where id = p_review for update;
  if old_status is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if p_status = 'published' then delete from public.review_reports where review_id = p_review; end if;
  if old_status is distinct from p_status then
    perform set_config('pz.moderating', 'on', true);
    update public.reviews set status = p_status where id = p_review;
    perform set_config('pz.moderating', 'off', true);
  end if;
  insert into public.admin_audit (actor_id, action, target_id, detail)
    values (uid, 'review_status', p_review, jsonb_build_object('from', old_status, 'to', p_status));
end $$;

-- =====================================================================
-- 6. RLS y permisos
-- =====================================================================
alter table public.review_votes enable row level security;
alter table public.review_reports enable row level security;

drop policy if exists "votos: ver los míos" on public.review_votes;
drop policy if exists "votos: crear los míos" on public.review_votes;
drop policy if exists "votos: borrar los míos" on public.review_votes;
drop policy if exists "denuncias: ver las mías" on public.review_reports;
drop policy if exists "denuncias: crear las mías" on public.review_reports;
drop policy if exists "denuncias: admins ven todas" on public.review_reports;

create policy "votos: ver los míos" on public.review_votes for select to authenticated using (user_id = (select auth.uid()));
create policy "votos: crear los míos" on public.review_votes for insert to authenticated with check (user_id = (select auth.uid()));
create policy "votos: borrar los míos" on public.review_votes for delete to authenticated using (user_id = (select auth.uid()));
create policy "denuncias: ver las mías" on public.review_reports for select to authenticated using (user_id = (select auth.uid()));
create policy "denuncias: crear las mías" on public.review_reports for insert to authenticated with check (user_id = (select auth.uid()));
create policy "denuncias: admins ven todas" on public.review_reports for select to authenticated using ((select public.is_admin()));

revoke all on public.review_votes, public.review_reports from anon, authenticated;
grant select, delete on public.review_votes to authenticated;
grant insert (review_id) on public.review_votes to authenticated;
grant select on public.review_reports to authenticated;
grant insert (review_id, reason) on public.review_reports to authenticated;

revoke all on function public.get_my_progress(), public.get_place_reviews(uuid, int), public.admin_review_queue(),
  public.admin_set_review_status(uuid, text) from public, anon, authenticated;
grant execute on function public.get_place_reviews(uuid, int) to anon, authenticated;
grant execute on function public.get_my_progress(), public.admin_review_queue(), public.admin_set_review_status(uuid, text) to authenticated;
revoke all on all functions in schema private from public, anon, authenticated;


-- Planazo · 0008: reseñas, Fase 3 (planes completos, escapadas, top del mes, fotos y resúmenes con IA).
-- Requiere 0001-0007. Se puede ejecutar más de una vez y no borra datos de nadie.
--
-- - Valoración del plan completo: nota, «¿encajó en tu presupuesto?» y «¿encajó en tu tiempo?». Solo de planes
--   guardados propios con fecha de hoy o anterior. Las medias se agrupan por zona (escapada o zona de Madrid).
-- - Top del mes: los sitios mejor valorados en los últimos 30 días.
-- - Fotos en las reseñas: se suben a Storage (bucket privado «review-photos») y quedan pendientes
--   hasta que un admin las aprueba. Solo se ven las aprobadas (y las tuyas).
-- - Resúmenes con IA: tabla de caché que solo escribe la Edge Function review-summary (con la clave de servicio).
-- - Puntos: +10 por plan valorado y +5 por foto aprobada (además de lo de la 0007).

-- =====================================================================
-- 0. Texto que necesita revisión (enlaces, teléfonos, insultos). Mismo criterio que en la 0006.
-- =====================================================================
create or replace function private.needs_review(p_text text) returns boolean
language sql immutable set search_path = '' as $$
  select lower(coalesce(p_text, '')) ~ '(https?://|www\.|\.com\b|\.es\b|@[a-z0-9_]{3,}|\d{3}[ .-]?\d{3}[ .-]?\d{3})'
      or lower(coalesce(p_text, '')) ~ '\m(gilipollas|cabr[oó]n(es)?|hijos? de puta|puta|put[oa]s|mierda|idiota|imb[eé]cil|subnormal|maric[oó]n|zorra|capullo)\M'
$$;

-- =====================================================================
-- 1. Valoración del plan completo
-- =====================================================================
create table if not exists public.plan_reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  itinerary_id uuid references public.itineraries on delete set null,
  zone text not null check (zone ~ '^[a-z0-9-]{2,24}$'),
  rating smallint not null check (rating between 1 and 5),
  fit_budget boolean,
  fit_time boolean,
  body text check (body is null or char_length(body) <= 300),
  status text not null default 'published' check (status in ('published', 'pending', 'hidden')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists plan_reviews_user_itin on public.plan_reviews (user_id, itinerary_id) where itinerary_id is not null;
create index if not exists plan_reviews_zone_idx on public.plan_reviews (zone) where status = 'published';

create table if not exists public.zone_ratings (
  zone text primary key,
  n int not null default 0,
  avg numeric(3, 2) not null default 0,
  bayes numeric(3, 2) not null default 0,
  fit_budget_pct int,
  fit_time_pct int,
  updated_at timestamptz not null default now()
);

create or replace function private.plan_review_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); today date := (now() at time zone 'Europe/Madrid')::date;
begin
  if tg_op = 'UPDATE' and current_setting('pz.moderating', true) = 'on' then new.updated_at := now(); return new; end if;
  if uid is not null then
    if tg_op = 'INSERT' then
      new.user_id := uid; new.created_at := now();
      if not exists (select 1 from auth.users where id = uid and email_confirmed_at is not null) then
        raise exception 'EMAIL_NOT_CONFIRMED' using errcode = '42501';
      end if;
      if new.itinerary_id is null or not exists (
        select 1 from public.itineraries where id = new.itinerary_id and user_id = uid and status = 'saved' and plan_date <= today) then
        raise exception 'PLAN_NOT_DONE' using errcode = '42501', hint = 'Solo se valoran planes tuyos ya vividos';
      end if;
      perform pg_advisory_xact_lock(hashtextextended('pz_planrev:' || uid::text, 0));
      if (select count(*) from public.plan_reviews where user_id = uid and created_at > now() - interval '24 hours') >= 10 then
        raise exception 'REVIEW_RATE_LIMIT' using errcode = '54000';
      end if;
    else
      if old.user_id <> uid then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
      if old.created_at < now() - interval '7 days' then raise exception 'REVIEW_LOCKED' using errcode = '42501'; end if;
      new.user_id := old.user_id; new.itinerary_id := old.itinerary_id; new.created_at := old.created_at;
    end if;
    new.body := nullif(btrim(new.body), '');
    new.status := case when private.needs_review(new.body) then 'pending'
                       when tg_op = 'UPDATE' and old.status = 'hidden' then 'hidden' else 'published' end;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists plan_reviews_before on public.plan_reviews;
create trigger plan_reviews_before before insert or update on public.plan_reviews for each row execute function private.plan_review_before();

create or replace function private.refresh_zone_rating(p_zone text) returns void
language plpgsql security definer set search_path = '' as $$
declare n int; s numeric; fb int; ft int;
begin
  select count(*), coalesce(sum(rating), 0),
    round(100.0 * count(*) filter (where fit_budget) / nullif(count(fit_budget), 0)),
    round(100.0 * count(*) filter (where fit_time) / nullif(count(fit_time), 0))
    into n, s, fb, ft from public.plan_reviews where zone = p_zone and status = 'published';
  if n = 0 then delete from public.zone_ratings where zone = p_zone; return; end if;
  insert into public.zone_ratings as z (zone, n, avg, bayes, fit_budget_pct, fit_time_pct, updated_at)
  values (p_zone, n, round(s / n, 2), round((5 * 3.8 + s) / (5 + n), 2), fb, ft, now())
  on conflict (zone) do update set n = excluded.n, avg = excluded.avg, bayes = excluded.bayes,
    fit_budget_pct = excluded.fit_budget_pct, fit_time_pct = excluded.fit_time_pct, updated_at = now();
end $$;

create or replace function private.plan_review_after() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op <> 'INSERT' then perform private.refresh_zone_rating(old.zone); end if;
  if tg_op <> 'DELETE' and (tg_op = 'INSERT' or new.zone <> old.zone) then perform private.refresh_zone_rating(new.zone); end if;
  return null;
end $$;
drop trigger if exists plan_reviews_after on public.plan_reviews;
create trigger plan_reviews_after after insert or update or delete on public.plan_reviews for each row execute function private.plan_review_after();

-- =====================================================================
-- 2. Fotos de las reseñas (Storage privado + tabla con estado de moderación)
-- =====================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('review-photos', 'review-photos', false, 1572864, array['image/webp', 'image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.review_photos (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null references public.reviews on delete cascade,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  path text not null unique check (path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(webp|jpg)$'),
  status text not null default 'pending' check (status in ('pending', 'published', 'hidden')),
  created_at timestamptz not null default now()
);
create index if not exists review_photos_review_idx on public.review_photos (review_id) where status = 'published';
create index if not exists review_photos_pending_idx on public.review_photos (created_at) where status = 'pending';

create or replace function private.review_photo_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if tg_op = 'UPDATE' and current_setting('pz.moderating', true) = 'on' then return new; end if;
  if uid is null then return new; end if;
  if tg_op = 'UPDATE' then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  new.user_id := uid; new.status := 'pending'; new.created_at := now();
  if not exists (select 1 from public.reviews where id = new.review_id and user_id = uid) then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if split_part(new.path, '/', 1) <> uid::text then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('pz_photo:' || uid::text, 0));
  if (select count(*) from public.review_photos where review_id = new.review_id) >= 3 then
    raise exception 'PHOTO_LIMIT' using errcode = '54000', hint = 'Máximo 3 fotos por reseña';
  end if;
  if (select count(*) from public.review_photos where user_id = uid and created_at > now() - interval '24 hours') >= 10 then
    raise exception 'REVIEW_RATE_LIMIT' using errcode = '54000';
  end if;
  return new;
end $$;
drop trigger if exists review_photos_before on public.review_photos;
create trigger review_photos_before before insert or update on public.review_photos for each row execute function private.review_photo_before();

-- ¿Esta ruta es de una foto aprobada? (security definer: la tabla de fotos tiene RLS y la regla de Storage la necesita)
create or replace function public.review_photo_is_public(p_path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.review_photos where path = p_path and status = 'published')
$$;

-- Permisos de Storage: cada persona sube y borra en su carpeta (su id); se leen las fotos aprobadas, las tuyas y,
-- si eres admin, todas (para moderar).
drop policy if exists "fotos reseñas: subir en mi carpeta" on storage.objects;
drop policy if exists "fotos reseñas: leer aprobadas, mías o admin" on storage.objects;
drop policy if exists "fotos reseñas: leer aprobadas" on storage.objects;
drop policy if exists "fotos reseñas: leer mías o admin" on storage.objects;
drop policy if exists "fotos reseñas: borrar las mías" on storage.objects;
create policy "fotos reseñas: subir en mi carpeta" on storage.objects for insert to authenticated
  with check (bucket_id = 'review-photos' and (storage.foldername(name))[1] = (select auth.uid())::text
              and lower(storage.extension(name)) in ('webp', 'jpg'));
create policy "fotos reseñas: leer aprobadas" on storage.objects for select to anon, authenticated
  using (bucket_id = 'review-photos' and public.review_photo_is_public(name));
create policy "fotos reseñas: leer mías o admin" on storage.objects for select to authenticated
  using (bucket_id = 'review-photos' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin())));
create policy "fotos reseñas: borrar las mías" on storage.objects for delete to authenticated
  using (bucket_id = 'review-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- =====================================================================
-- 3. Puntos (se amplía la fórmula de la 0007) y reseñas públicas con fotos
-- =====================================================================
create or replace function private.user_points(p_user uuid) returns int
language sql stable security definer set search_path = '' as $$
  select (
    coalesce((select sum(10
      + case when char_length(coalesce(r.body, '')) >= 20 then 10 else 0 end
      + case when r.verified then 10 else 0 end
      + 2 * (select count(*) from public.review_votes v where v.review_id = r.id))
      from public.reviews r where r.user_id = p_user and r.status = 'published'), 0)
    + 10 * (select count(*) from public.plan_reviews pr where pr.user_id = p_user and pr.status = 'published')
    + 5 * (select count(*) from public.review_photos ph where ph.user_id = p_user and ph.status = 'published')
  )::int
$$;

create or replace function public.get_my_progress() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when auth.uid() is null then null else jsonb_build_object(
    'points', private.user_points(auth.uid()),
    'helpful_received', (select count(*) from public.review_votes v join public.reviews r on r.id = v.review_id
                         where r.user_id = auth.uid() and r.status = 'published'),
    'photos_published', (select count(*) from public.review_photos where user_id = auth.uid() and status = 'published')) end
$$;

create or replace function public.get_place_reviews(p_place uuid, p_limit int default 20) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x order by x.helpful desc, x.verified desc, x.created_at desc), '[]'::jsonb) from (
    select r.id, r.rating, r.tags, r.body, r.verified, r.created_at,
      private.level_name(private.user_points(r.user_id)) as level,
      (select count(*) from public.review_votes v where v.review_id = r.id)::int as helpful,
      exists (select 1 from public.review_votes v where v.review_id = r.id and v.user_id = auth.uid()) as voted,
      exists (select 1 from public.review_reports rp where rp.review_id = r.id and rp.user_id = auth.uid()) as reported,
      coalesce(r.user_id = auth.uid(), false) as mine,
      coalesce((select jsonb_agg(ph.path order by ph.created_at) from public.review_photos ph
                where ph.review_id = r.id and ph.status = 'published'), '[]'::jsonb) as photos
    from public.reviews r
    where r.place_id = p_place and r.status = 'published'
    order by (select count(*) from public.review_votes v where v.review_id = r.id) desc, r.verified desc, r.created_at desc
    limit least(greatest(coalesce(p_limit, 20), 1), 50)
  ) x
$$;

-- =====================================================================
-- 4. Top del mes: sitios mejor valorados en los últimos N días (media bayesiana con 2 votos previos de 3,8).
-- =====================================================================
create or replace function public.get_monthly_top(p_days int default 30, p_limit int default 60) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x order by x.score desc, x.n desc), '[]'::jsonb) from (
    select place_id, count(*)::int as n, round(avg(rating), 2) as avg,
      round((2 * 3.8 + sum(rating)) / (2 + count(*)), 3) as score
    from public.reviews
    where status = 'published' and created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 90))
    group by place_id
    order by round((2 * 3.8 + sum(rating)) / (2 + count(*)), 3) desc, count(*) desc
    limit least(greatest(coalesce(p_limit, 60), 1), 200)
  ) x
$$;

-- =====================================================================
-- 5. Moderación de fotos (admins)
-- =====================================================================
create or replace function public.admin_photo_queue() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(x order by x.created_at), '[]'::jsonb) from (
    select ph.id, ph.path, ph.created_at, r.place_id, r.rating, r.body
    from public.review_photos ph join public.reviews r on r.id = ph.review_id
    where ph.status = 'pending' order by ph.created_at limit 100) x);
end $$;

create or replace function public.admin_set_photo_status(p_photo uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare old_status text;
begin
  if not public.is_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if p_status is null or p_status not in ('published', 'hidden') then raise exception 'INVALID_VALUE' using errcode = '22023'; end if;
  select status into old_status from public.review_photos where id = p_photo for update;
  if old_status is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform set_config('pz.moderating', 'on', true);
  update public.review_photos set status = p_status where id = p_photo;
  perform set_config('pz.moderating', 'off', true);
  insert into public.admin_audit (actor_id, action, target_id, detail)
    values (auth.uid(), 'photo_status', p_photo, jsonb_build_object('from', old_status, 'to', p_status));
end $$;

-- =====================================================================
-- 6. Caché de resúmenes con IA (solo la Edge Function, con la clave de servicio)
-- =====================================================================
create table if not exists public.place_summaries (
  place_id uuid primary key references public.places on delete cascade,
  summary text not null check (char_length(summary) <= 600),
  based_on int not null,
  updated_at timestamptz not null default now()
);

-- =====================================================================
-- 7. RLS y permisos
-- =====================================================================
alter table public.plan_reviews enable row level security;
alter table public.zone_ratings enable row level security;
alter table public.review_photos enable row level security;
alter table public.place_summaries enable row level security; -- sin reglas: solo la clave de servicio

drop policy if exists "reseñas de planes: ver las mías" on public.plan_reviews;
drop policy if exists "reseñas de planes: crear las mías" on public.plan_reviews;
drop policy if exists "reseñas de planes: editar las mías" on public.plan_reviews;
drop policy if exists "reseñas de planes: borrar las mías" on public.plan_reviews;
drop policy if exists "medias de zona: lectura pública" on public.zone_ratings;
drop policy if exists "fotos: ver las mías" on public.review_photos;
drop policy if exists "fotos: crear las mías" on public.review_photos;
drop policy if exists "fotos: borrar las mías" on public.review_photos;

create policy "reseñas de planes: ver las mías" on public.plan_reviews for select to authenticated using (user_id = (select auth.uid()));
create policy "reseñas de planes: crear las mías" on public.plan_reviews for insert to authenticated with check (user_id = (select auth.uid()));
create policy "reseñas de planes: editar las mías" on public.plan_reviews for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "reseñas de planes: borrar las mías" on public.plan_reviews for delete to authenticated using (user_id = (select auth.uid()));
create policy "medias de zona: lectura pública" on public.zone_ratings for select to anon, authenticated using (true);
create policy "fotos: ver las mías" on public.review_photos for select to authenticated using (user_id = (select auth.uid()));
create policy "fotos: crear las mías" on public.review_photos for insert to authenticated with check (user_id = (select auth.uid()));
create policy "fotos: borrar las mías" on public.review_photos for delete to authenticated using (user_id = (select auth.uid()));

revoke all on public.plan_reviews, public.zone_ratings, public.review_photos, public.place_summaries from anon, authenticated;
grant select on public.zone_ratings to anon, authenticated;
grant select, delete on public.plan_reviews to authenticated;
grant insert (itinerary_id, zone, rating, fit_budget, fit_time, body) on public.plan_reviews to authenticated;
grant update (zone, rating, fit_budget, fit_time, body) on public.plan_reviews to authenticated;
grant select, delete on public.review_photos to authenticated;
grant insert (review_id, path) on public.review_photos to authenticated;

revoke all on function public.get_my_progress(), public.get_place_reviews(uuid, int), public.get_monthly_top(int, int),
  public.admin_photo_queue(), public.admin_set_photo_status(uuid, text), public.review_photo_is_public(text) from public, anon, authenticated;
grant execute on function public.get_place_reviews(uuid, int), public.get_monthly_top(int, int), public.review_photo_is_public(text) to anon, authenticated;
grant execute on function public.get_my_progress(), public.admin_photo_queue(), public.admin_set_photo_status(uuid, text) to authenticated;
revoke all on all functions in schema private from public, anon, authenticated;


-- Seed generado por scripts/gen-seed.mjs: 175 lugares reales de Madrid y escapadas por la Comunidad (is_verified = false).
insert into public.places (id,name,category,description,address,lat,lng,neighborhood,price_level,avg_cost_eur,avg_duration_min,opening_hours,indoor,tags,external_url,is_verified) values
('4d195b17-6b93-5b5c-a87f-204c51295f63','Parque del Retiro','parque','El gran pulmón verde del centro: paseos, estanque y rincones para desconectar.','Plaza de la Independencia, 7',40.4153,-3.6845,'Retiro',0,0,90,'{"sat":["06:00","22:00"],"sun":["06:00","22:00"]}'::jsonb,false,array['naturaleza','tranquilo','familia','pareja']::text[],'https://www.esmadrid.com/informacion-turistica/parque-del-retiro',false),
('97b5fefd-5a8f-5122-afbc-90a141296c1b','Palacio de Cristal','parque','Pabellón de hierro y vidrio junto a un lago, con instalaciones de arte contemporáneo.','Paseo de Cuba, 4 (Parque del Retiro)',40.4136,-3.6826,'Retiro',0,0,30,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,true,array['cultura','naturaleza','tranquilo','pareja']::text[],'https://www.museoreinasofia.es/visita/palacio-cristal',false),
('d7d4fc8e-aa9c-54ca-a221-e27e5f3fd3bf','Templo de Debod','mirador','Templo egipcio en un parque con uno de los mejores atardeceres de Madrid.','Calle Ferraz, 1',40.424,-3.7178,'Argüelles',0,0,45,'{"sat":["07:00","23:00"],"sun":["07:00","23:00"]}'::jsonb,false,array['cultura','naturaleza','atardecer','pareja','tranquilo']::text[],'https://www.openstreetmap.org/search?query=Templo%20de%20Debod%2C%20Madrid',false),
('e71319d3-48e2-5bcb-afbf-cfd984eb50c6','Madrid Río','parque','Parque lineal junto al Manzanares para pasear, correr o ir en bici.','Puente de Segovia',40.4114,-3.72,'Arganzuela',0,0,75,'{"sat":["00:00","23:59"],"sun":["00:00","23:59"]}'::jsonb,false,array['naturaleza','deporte','familia','activo']::text[],'https://www.openstreetmap.org/search?query=Madrid%20R%C3%ADo%2C%20Madrid',false),
('4ac20db2-fead-5d5f-a7a8-8288348201df','Lago de la Casa de Campo','parque','Lago con vistas al skyline en el mayor parque de la ciudad.','Paseo de la Puerta del Ángel, 1',40.4196,-3.7383,'Casa de Campo',0,0,90,'{"sat":["07:00","22:00"],"sun":["07:00","22:00"]}'::jsonb,false,array['naturaleza','deporte','familia','amigos']::text[],'https://www.openstreetmap.org/search?query=Lago%20de%20la%20Casa%20de%20Campo%2C%20Madrid',false),
('95c3349c-6ac6-5506-ad33-0858e8b798d5','Rosaleda del Parque del Oeste','parque','Jardín de rosas con cientos de variedades, ideal para un paseo sin prisa.','Paseo del Pintor Rosales, 2',40.4278,-3.723,'Moncloa',0,0,45,'{"sat":["10:00","20:00"],"sun":["10:00","20:00"]}'::jsonb,false,array['naturaleza','tranquilo','pareja']::text[],'https://www.openstreetmap.org/search?query=Rosaleda%20Ram%C3%B3n%20Ortiz%2C%20Madrid',false),
('c6de165d-5f9c-533a-a55a-19864927f909','Real Jardín Botánico','parque','Jardín histórico del siglo XVIII con invernaderos y colecciones de plantas.','Plaza de Murillo, 2',40.4111,-3.6912,'Cortes',1,6,60,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,false,array['naturaleza','cultura','tranquilo','pareja']::text[],'https://www.rjb.csic.es',false),
('3f7b6087-107b-5fa3-a8c3-36f7c60da931','Parque El Capricho','parque','Jardín romántico abierto solo los fines de semana, con laberinto y templetes.','Paseo de la Alameda de Osuna, 25',40.4555,-3.5995,'Alameda de Osuna',0,0,90,'{"sat":["09:00","18:30"],"sun":["09:00","18:30"]}'::jsonb,false,array['naturaleza','tranquilo','pareja','fotogenico']::text[],'https://www.openstreetmap.org/search?query=Parque%20El%20Capricho%2C%20Madrid',false),
('07677651-db86-5725-ab69-492f9da97d13','Museo del Prado','museo','Velázquez, Goya y El Bosco en una de las pinacotecas más importantes del mundo.','Calle de Ruiz de Alarcón, 23',40.4138,-3.6921,'Cortes',2,15,120,'{"sat":["10:00","20:00"],"sun":["10:00","19:00"]}'::jsonb,true,array['cultura','lluvia','pareja','solo']::text[],'https://www.museodelprado.es',false),
('fa74b4ed-8b86-5ef2-a963-bfcf3f7bd59e','Museo Reina Sofía','museo','Arte moderno y contemporáneo, con el Guernica de Picasso como gran icono.','Calle de Santa Isabel, 52',40.408,-3.6943,'Embajadores',2,12,105,'{"sat":["10:00","21:00"],"sun":["10:00","14:30"]}'::jsonb,true,array['cultura','lluvia','solo','amigos']::text[],'https://www.museoreinasofia.es',false),
('813f9eb8-44d8-502e-adcc-08acf2567f8e','Museo Thyssen-Bornemisza','museo','Un recorrido por ocho siglos de pintura europea en un palacio del Paseo del Prado.','Paseo del Prado, 8',40.416,-3.6948,'Cortes',2,14,105,'{"sat":["10:00","19:00"],"sun":["10:00","19:00"]}'::jsonb,true,array['cultura','lluvia','pareja','solo']::text[],'https://www.museothyssen.org',false),
('3e4688c1-ae77-51ef-a06a-8354074e1e57','Palacio Real','museo','Residencia oficial de la Corona con salones históricos y la Armería Real.','Calle de Bailén, s/n',40.418,-3.7143,'Palacio',2,14,90,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,true,array['cultura','lluvia','familia']::text[],'https://www.patrimonionacional.es',false),
('95952825-7b31-5168-a1f5-7d86be1f4efb','Museo Sorolla','museo','La casa-taller del pintor de la luz, con un jardín andaluz precioso.','Paseo del General Martínez Campos, 37',40.4355,-3.6925,'Chamberí',1,3,60,'{"sat":["09:30","20:00"],"sun":["10:00","15:00"]}'::jsonb,true,array['cultura','tranquilo','lluvia','pareja']::text[],'https://www.openstreetmap.org/search?query=Museo%20Sorolla%2C%20Madrid',false),
('a542c9a5-36b1-5bab-a395-0fbed4e841f1','CaixaForum Madrid','museo','Exposiciones temporales bajo el famoso jardín vertical.','Paseo del Prado, 36',40.4111,-3.6935,'Cortes',1,6,75,'{"sat":["10:00","20:00"],"sun":["10:00","20:00"]}'::jsonb,true,array['cultura','lluvia','amigos']::text[],'https://caixaforum.org/es/madrid',false),
('969f3435-97be-5e8b-a943-97541abe21e6','Matadero Madrid','centro cultural','Antiguo matadero convertido en centro de creación con cine, teatro y exposiciones.','Plaza de Legazpi, 8',40.392,-3.6975,'Arganzuela',0,0,75,'{"sat":["10:00","22:00"],"sun":["10:00","22:00"]}'::jsonb,true,array['cultura','amigos','lluvia','alternativo']::text[],'https://www.mataderomadrid.org',false),
('e9895fcb-5bd2-52a0-a80c-8aa27e121a1e','Museo Lázaro Galdiano','museo','Palacete con una colección íntima de arte y objetos de lujo.','Calle de Serrano, 122',40.4369,-3.687,'Salamanca',1,7,75,'{"sat":["09:30","15:00"],"sun":["10:00","15:00"]}'::jsonb,true,array['cultura','tranquilo','lluvia']::text[],'https://www.flg.es',false),
('5e3030de-18f3-5b8c-a09d-c34e373c8124','Museo Arqueológico Nacional','museo','De la prehistoria a la Edad Moderna, con la Dama de Elche.','Calle de Serrano, 13',40.4237,-3.6893,'Recoletos',1,3,90,'{"sat":["09:30","20:00"],"sun":["09:30","15:00"]}'::jsonb,true,array['cultura','familia','lluvia']::text[],'https://www.man.es',false),
('4011cac1-97b7-5e2d-a5bb-33d108d33d44','Plaza Mayor','paseo','La plaza porticada del Madrid de los Austrias, punto de partida perfecto.','Plaza Mayor',40.4155,-3.7074,'Sol',0,0,30,'{"sat":["00:00","23:59"],"sun":["00:00","23:59"]}'::jsonb,false,array['cultura','familia','amigos']::text[],'https://www.openstreetmap.org/search?query=Plaza%20Mayor%2C%20Madrid',false),
('38151d58-6143-54bc-a696-8b4a8a62bd77','Azotea del Círculo de Bellas Artes','mirador','Vistas de 360º sobre la Gran Vía y Cibeles desde una azotea con terraza.','Calle de Alcalá, 42',40.4183,-3.6967,'Centro',1,5,45,'{"sat":["09:00","23:59"],"sun":["09:00","23:59"]}'::jsonb,false,array['cultura','nocturno','atardecer','pareja','amigos']::text[],'https://www.circulobellasartes.com',false),
('f4da0c8c-402e-5337-abc9-5fcf133faba9','Faro de Moncloa','mirador','Mirador acristalado a 92 metros con vistas hasta la sierra.','Avenida de los Reyes Católicos, s/n',40.4372,-3.7228,'Moncloa',1,4,40,'{"sat":["09:30","20:00"],"sun":["09:30","20:00"]}'::jsonb,true,array['cultura','familia','lluvia','fotogenico']::text[],'https://www.openstreetmap.org/search?query=Faro%20de%20Moncloa%2C%20Madrid',false),
('0aade165-a1aa-5ab4-ab3c-0ce9e50a090f','Cerro del Tío Pío','mirador','Colinas con una panorámica del skyline muy popular al atardecer.','Calle de Benjamín Palencia, 2',40.3954,-3.6507,'Vallecas',0,0,60,'{"sat":["00:00","23:59"],"sun":["00:00","23:59"]}'::jsonb,false,array['naturaleza','atardecer','amigos','alternativo']::text[],'https://www.openstreetmap.org/search?query=Parque%20Cerro%20del%20T%C3%ADo%20P%C3%ADo%2C%20Madrid',false),
('0af6c820-eda8-5cb0-a574-5e6d5da7f0e5','Mercado de San Miguel','mercado','Mercado de hierro de 1916 con puestos gourmet para picar de todo.','Plaza de San Miguel, s/n',40.4153,-3.709,'Sol',3,22,60,'{"sat":["10:00","23:59"],"sun":["10:00","23:59"]}'::jsonb,true,array['gastronomia','mercadillos','amigos','lluvia']::text[],'https://mercadodesanmiguel.es',false),
('b16593fc-ad5c-54f4-a12e-69348788e0c1','Mercado de San Fernando','mercado','Mercado de barrio multicultural con barras, libros al peso y buen ambiente.','Calle de Embajadores, 41',40.4087,-3.702,'Lavapiés',1,12,60,'{"sat":["09:00","23:59"],"sun":["12:00","17:00"]}'::jsonb,true,array['gastronomia','mercadillos','amigos','alternativo','lluvia']::text[],'https://www.openstreetmap.org/search?query=Mercado%20de%20San%20Fernando%2C%20Madrid',false),
('04d8c015-2591-5239-afb2-3570f03de060','El Rastro','mercadillo','El mercadillo más famoso de Madrid, solo los domingos por la mañana.','Calle de la Ribera de Curtidores',40.4087,-3.7075,'La Latina',0,0,90,'{"sun":["09:00","15:00"]}'::jsonb,false,array['mercadillos','cultura','amigos']::text[],'https://www.openstreetmap.org/search?query=El%20Rastro%2C%20Madrid',false),
('e97fd04d-a6ec-52b4-a8f9-fc9dd33a155f','Mercado de Antón Martín','mercado','Puestos de toda la vida junto a barras de cocina japonesa, italiana o vegana.','Calle de Santa Isabel, 5',40.4122,-3.6985,'Lavapiés',1,12,50,'{"sat":["09:00","17:00"]}'::jsonb,true,array['gastronomia','mercadillos','lluvia','alternativo']::text[],'https://www.openstreetmap.org/search?query=Mercado%20de%20Ant%C3%B3n%20Mart%C3%ADn%2C%20Madrid',false),
('a6128f5e-bef5-5633-a2c4-dc18579afd69','Mercado de Motores','mercadillo','Mercadillo de diseño y food trucks entre trenes antiguos (un fin de semana al mes).','Paseo de las Delicias, 61 (Museo del Ferrocarril)',40.3984,-3.6941,'Delicias',1,8,90,'{"sat":["11:00","22:00"],"sun":["11:00","22:00"]}'::jsonb,true,array['mercadillos','gastronomia','familia','amigos']::text[],'https://www.mercadodemotores.es',false),
('8597c3e9-c86d-560c-a9c2-47559c604c3e','Mercado de San Ildefonso','mercado','Street food market de tres plantas con terrazas en pleno Malasaña.','Calle de Fuencarral, 57',40.4232,-3.7022,'Malasaña',2,15,60,'{"sat":["12:00","23:59"],"sun":["12:00","23:59"]}'::jsonb,true,array['gastronomia','nocturno','amigos','lluvia']::text[],'https://www.openstreetmap.org/search?query=Mercado%20de%20San%20Ildefonso%2C%20Madrid',false),
('94af5864-e621-5563-a7a5-9bceea4675ef','Chocolatería San Ginés','cafetería','Chocolate con churros desde 1894, abierto hasta muy tarde.','Pasadizo de San Ginés, 5',40.417,-3.707,'Sol',1,6,30,'{"sat":["08:00","23:59"],"sun":["08:00","23:59"]}'::jsonb,true,array['gastronomia','familia','pareja','lluvia','nocturno']::text[],'https://chocolateriasangines.com',false),
('252da290-b94c-515d-af06-f0ca7e958f7e','Casa Lucio','restaurante','Templo de los huevos rotos en la Cava Baja, cocina castiza de siempre.','Calle de la Cava Baja, 35',40.412,-3.7095,'La Latina',3,45,90,'{"sat":["13:00","23:30"],"sun":["13:00","23:30"]}'::jsonb,true,array['gastronomia','familia','pareja','lluvia']::text[],'https://www.casalucio.es',false),
('687a982f-657b-5be9-ad88-da008295850b','Sobrino de Botín','restaurante','Considerado el restaurante más antiguo del mundo; cochinillo y cordero asado.','Calle de los Cuchilleros, 17',40.4142,-3.7081,'Sol',4,55,105,'{"sat":["13:00","23:30"],"sun":["13:00","23:30"]}'::jsonb,true,array['gastronomia','cultura','pareja','lluvia']::text[],'https://botin.es',false),
('b683e7a5-5621-5c4a-ab69-141c96477e05','Casa Labra','bar','Taberna centenaria famosa por sus croquetas y soldaditos de Pavía.','Calle de Tetuán, 12',40.4176,-3.705,'Sol',1,10,40,'{"sat":["11:00","23:00"],"sun":["11:00","23:00"]}'::jsonb,true,array['gastronomia','amigos','solo']::text[],'https://www.openstreetmap.org/search?query=Casa%20Labra%2C%20Madrid',false),
('d73b99a2-0276-5c41-aba5-b682e2e0a302','Casa Revuelta','bar','Barra clásica de tapas de bacalao rebozado junto a la Plaza Mayor.','Calle de Latoneros, 3',40.4141,-3.7083,'Sol',1,8,35,'{"sat":["10:30","16:00"],"sun":["10:30","16:00"]}'::jsonb,true,array['gastronomia','amigos','solo']::text[],'https://www.openstreetmap.org/search?query=Casa%20Revuelta%2C%20Madrid',false),
('5021b1b8-8dc9-5e24-a819-ef0f30786e59','Café Gijón','cafetería','Café literario de 1888 para una pausa con historia.','Paseo de Recoletos, 21',40.4219,-3.6925,'Recoletos',2,12,45,'{"sat":["08:00","23:59"],"sun":["08:00","23:59"]}'::jsonb,true,array['gastronomia','cultura','tranquilo','lluvia','solo']::text[],'https://cafegijon.com',false),
('9fed3931-0d78-5f90-a95e-7cccfe2b7c6c','Bodega de la Ardosa','bar','Taberna de 1892 con una de las tortillas más celebradas de la ciudad.','Calle de Colón, 13',40.4233,-3.7008,'Malasaña',1,12,50,'{"sat":["12:00","23:59"],"sun":["12:00","23:59"]}'::jsonb,true,array['gastronomia','nocturno','amigos']::text[],'https://www.openstreetmap.org/search?query=Bodega%20de%20la%20Ardosa%2C%20Madrid',false),
('574c5f90-83cb-5837-a064-e2b72c885863','La Venencia','bar','Bar de jerez detenido en el tiempo, sin fotos y con mucho encanto.','Calle de Echegaray, 7',40.4155,-3.6989,'Huertas',1,10,45,'{"sat":["13:00","23:59"],"sun":["13:00","23:59"]}'::jsonb,true,array['nocturno','gastronomia','pareja','amigos']::text[],'https://www.openstreetmap.org/search?query=La%20Venencia%2C%20Madrid',false),
('81a7c3b0-a9c1-5152-a8c1-b394fb42d2d2','Café Central','club de jazz','Club de jazz mítico con conciertos en directo cada noche.','Plaza del Ángel, 10',40.4146,-3.7014,'Huertas',2,20,90,'{"sat":["11:30","23:59"],"sun":["11:30","23:59"]}'::jsonb,true,array['nocturno','cultura','pareja','lluvia']::text[],'https://www.cafecentralmadrid.com',false),
('9301a3d3-cf02-5f78-a42d-6b17d24c9e43','Corral de la Morería','tablao','Tablao flamenco histórico con espectáculo cada noche.','Calle de la Morería, 17',40.4122,-3.7146,'La Latina',4,55,90,'{"sat":["18:00","23:59"],"sun":["18:00","23:59"]}'::jsonb,true,array['nocturno','cultura','pareja','lluvia']::text[],'https://www.corraldelamoreria.com',false),
('c4d4173e-8b17-5f62-ad77-b241ff448529','Barcas del Estanque del Retiro','deporte','Remar en el estanque frente al monumento a Alfonso XII.','Paseo de la Argentina (Estanque Grande)',40.4174,-3.6829,'Retiro',1,8,45,'{"sat":["10:00","19:00"],"sun":["10:00","19:00"]}'::jsonb,false,array['deporte','naturaleza','pareja','familia','activo']::text[],'https://www.openstreetmap.org/search?query=Estanque%20Grande%20del%20Retiro%2C%20Madrid',false),
('35a753a3-203a-5c17-aeed-d4e5e2cb0658','Parque Juan Carlos I','deporte','Gran parque con carril bici, ría y préstamo de bicis los fines de semana.','Avenida de Logroño, s/n',40.4637,-3.6108,'Barajas',0,0,90,'{"sat":["07:00","23:00"],"sun":["07:00","23:00"]}'::jsonb,false,array['deporte','naturaleza','familia','activo']::text[],'https://www.openstreetmap.org/search?query=Parque%20Juan%20Carlos%20I%2C%20Madrid',false),
('fd1b0927-a507-540f-a388-7e70d8808e65','Tour del Estadio Santiago Bernabéu','deporte','Visita al estadio renovado, vestuarios y museo del club.','Avenida de Concha Espina, 1',40.4531,-3.6883,'Chamartín',3,28,90,'{"sat":["10:00","19:00"],"sun":["10:00","19:00"]}'::jsonb,true,array['deporte','amigos','familia','lluvia']::text[],'https://www.realmadrid.com',false),
('e5cbe230-9d8f-50ae-abea-4582aa224c4b','Zoo Aquarium de Madrid','ocio','Zoo y acuario con delfinario y exhibición de aves; se come dentro del parque.','Casa de Campo, s/n',40.4086,-3.7625,'Casa de Campo',3,26,300,'{"sat":["10:30","18:00"],"sun":["10:30","18:00"]}'::jsonb,false,array['familia','niños','naturaleza','animales','dia-completo']::text[],'https://www.zoomadrid.com',false),
('022829d5-8638-57be-a696-47e55ca35e8b','Parque de Atracciones de Madrid','ocio','Montañas rusas, zona infantil Nickelodeon y espectáculos; con restaurantes dentro. Cierra entre mediados de enero y finales de febrero.','Casa de Campo, s/n',40.4128,-3.7508,'Casa de Campo',3,32,300,'{"sat":["12:00","19:00"],"sun":["12:00","19:00"]}'::jsonb,false,array['familia','niños','amigos','activo','atracciones','dia-completo','temporada-3-12']::text[],'https://www.parquedeatracciones.es',false),
('5395c262-78c5-5e08-a974-1de1be64f902','Faunia','ocio','Parque de naturaleza con ecosistemas a cubierto: pingüinos, selva tropical y granja.','Avenida de las Comunidades, 28',40.3919,-3.6125,'Valdebernardo',3,25,300,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,true,array['familia','niños','naturaleza','animales','lluvia','dia-completo']::text[],'https://www.faunia.es',false),
('68b83b01-60cc-5d57-a94c-2fbb96d0efd5','Teleférico de Madrid','ocio','Cabinas sobre el Parque del Oeste hasta la Casa de Campo. Cerrado por reforma: la reapertura está prevista para 2027.','Paseo del Pintor Rosales, s/n',40.4265,-3.7205,'Argüelles',1,7,50,'{}'::jsonb,false,array['familia','niños','pareja','fotogenico','naturaleza']::text[],'https://www.openstreetmap.org/search?query=Telef%C3%A9rico%20de%20Madrid%2C%20Madrid',false),
('13b2a082-0b17-509f-a8a5-ce2ed16f23d6','Planetario de Madrid','museo','Proyecciones bajo la cúpula y exposiciones sobre el universo para todas las edades.','Avenida del Planetario, 16 (Parque Tierno Galván)',40.3926,-3.6838,'Arganzuela',1,4,75,'{"sat":["11:00","20:00"],"sun":["11:00","20:00"]}'::jsonb,true,array['familia','niños','cultura','lluvia']::text[],'https://www.planetmad.es',false),
('c4b20b7a-ded5-5212-a7fa-978b45f57088','Museo de Cera de Madrid','ocio','Más de 450 figuras de cera, simuladores y un tren del terror para los mayores.','Paseo de Recoletos, 41',40.4253,-3.6906,'Recoletos',3,22,75,'{"sat":["10:00","20:30"],"sun":["10:00","20:30"]}'::jsonb,true,array['familia','niños','lluvia','amigos']::text[],'https://www.openstreetmap.org/search?query=Museo%20de%20Cera%20de%20Madrid%2C%20Madrid',false),
('48128ddf-355e-569d-ab9c-cc5ac30ee043','Palacio de Hielo','deporte','Pista de patinaje sobre hielo cubierta, con alquiler de patines.','Calle de Silvano, 77',40.4632,-3.6371,'Hortaleza',2,12,90,'{"sat":["11:00","21:00"],"sun":["11:00","21:00"]}'::jsonb,true,array['familia','niños','amigos','activo','deporte','lluvia']::text[],'https://www.openstreetmap.org/search?query=Palacio%20de%20Hielo%2C%20Madrid',false),
('29a467c6-d2da-52cc-a983-6c81f263ba20','Tour del Estadio Metropolitano','deporte','Visita al estadio del Atlético de Madrid: vestuarios, banquillos y museo. Cambia en días de partido.','Avenida de Luis Aragonés, 4',40.4361,-3.5994,'San Blas',2,25,90,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,false,array['deporte','familia','niños','amigos']::text[],'https://www.openstreetmap.org/search?query=Estadio%20Metropolitano%2C%20Madrid',false),
('4c51e7f2-3d6c-5aee-a12c-6cb6d7e786d2','Museo Nacional de Ciencias Naturales','museo','Dinosaurios, minerales y la sala de biodiversidad; talleres familiares el fin de semana.','Calle de José Gutiérrez Abascal, 2',40.441,-3.6903,'Chamartín',1,7,120,'{"sat":["10:00","20:00"],"sun":["10:00","14:30"]}'::jsonb,true,array['familia','niños','cultura','naturaleza','lluvia']::text[],'https://www.mncn.csic.es',false),
('5e7695ad-94d8-5a75-ab85-fd965e18c9f1','Museo del Ferrocarril','museo','Locomotoras de vapor en la antigua estación de Delicias, con maquetas y tren de jardín.','Paseo de las Delicias, 61',40.3983,-3.6942,'Delicias',1,6,90,'{"sat":["10:00","15:00"],"sun":["10:00","15:00"]}'::jsonb,true,array['familia','niños','cultura','lluvia']::text[],'https://www.museodelferrocarril.org',false),
('bfeb3ebc-4f06-5beb-a69b-9163359068e6','Museo Naval','museo','Maquetas de barcos, mascarones y el primer mapa con América. Donativo voluntario.','Paseo del Prado, 3',40.4175,-3.6928,'Cortes',0,0,75,'{"sat":["10:00","19:00"],"sun":["10:00","15:00"]}'::jsonb,true,array['familia','niños','cultura','lluvia']::text[],'https://www.openstreetmap.org/search?query=Museo%20Naval%2C%20Madrid',false),
('d25d8aa7-1acb-5954-a617-6f9539cf969c','Museo de América','museo','Tesoros precolombinos, el códice Tro-Cortesiano y momias andinas. Gratis los domingos.','Avenida de los Reyes Católicos, 6',40.4381,-3.7221,'Moncloa',1,3,90,'{"sat":["09:30","15:00"],"sun":["10:00","15:00"]}'::jsonb,true,array['familia','cultura','lluvia','tranquilo']::text[],'https://www.openstreetmap.org/search?query=Museo%20de%20Am%C3%A9rica%2C%20Madrid',false),
('b9c49275-c370-5068-aac0-768217c85cc0','Museo Nacional de Antropología','museo','Viaje por las culturas del mundo junto a Atocha, con piezas que sorprenden a los niños.','Calle de Alfonso XII, 68',40.4077,-3.689,'Retiro',1,3,60,'{"sat":["09:30","20:00"],"sun":["10:00","15:00"]}'::jsonb,true,array['familia','cultura','lluvia','tranquilo']::text[],'https://www.openstreetmap.org/search?query=Museo%20Nacional%20de%20Antropolog%C3%ADa%2C%20Madrid',false),
('00d4fca9-164b-5825-a75e-e818cede9986','Museo del Aire','museo','Más de 150 aviones en hangares y al aire libre junto al aeródromo de Cuatro Vientos.','Autovía A-5, km 10,7',40.3659,-3.8038,'Cuatro Vientos',0,0,150,'{"sat":["10:00","14:00"],"sun":["10:00","14:00"]}'::jsonb,false,array['familia','niños','cultura']::text[],'https://www.openstreetmap.org/search?query=Museo%20de%20Aeron%C3%A1utica%20y%20Astron%C3%A1utica%2C%20Madrid',false),
('f8271a39-438c-556a-a88b-14bd5e8ee2d4','Museo Geominero','museo','Vitrinas centenarias llenas de minerales, fósiles y meteoritos. Gratis.','Calle de Ríos Rosas, 23',40.4427,-3.6996,'Chamberí',0,0,60,'{"sat":["10:00","14:00"],"sun":["10:00","14:00"]}'::jsonb,true,array['familia','niños','cultura','lluvia','tranquilo']::text[],'https://www.openstreetmap.org/search?query=Museo%20Geominero%2C%20Madrid',false),
('c06c3f05-bbe7-50c1-a954-4bebb52bb260','Museo de Historia de Madrid','museo','La gran maqueta de Madrid de 1830 y la historia de la ciudad. Gratis.','Calle de Fuencarral, 78',40.4258,-3.7008,'Malasaña',0,0,75,'{"sat":["10:00","20:00"],"sun":["10:00","20:00"]}'::jsonb,true,array['familia','cultura','lluvia']::text[],'https://www.openstreetmap.org/search?query=Museo%20de%20Historia%20de%20Madrid%2C%20Madrid',false),
('01b8c370-8c30-5126-acb5-58282ecbd3f4','Museo de San Isidro','museo','Los orígenes de Madrid, con el pozo del milagro de San Isidro. Gratis y con talleres.','Plaza de San Andrés, 2',40.4122,-3.7109,'La Latina',0,0,45,'{"sat":["10:00","20:00"],"sun":["10:00","15:00"]}'::jsonb,true,array['familia','cultura','lluvia','tranquilo']::text[],'https://www.openstreetmap.org/search?query=Museo%20de%20San%20Isidro%2C%20Madrid',false),
('1b14b877-a304-5e1d-a71a-22c9176c3e34','Museo Casa de la Moneda','museo','Monedas, billetes y sellos de todas las épocas, con talleres para niños. Gratis.','Calle del Doctor Esquerdo, 36',40.4229,-3.669,'Salamanca',0,0,75,'{"sat":["10:00","17:00"],"sun":["10:00","14:00"]}'::jsonb,true,array['familia','cultura','lluvia','tranquilo']::text[],'https://www.openstreetmap.org/search?query=Museo%20Casa%20de%20la%20Moneda%2C%20Madrid',false),
('a51291cf-2029-591c-af71-e52166024bd8','Real Observatorio de Madrid','museo','Edificio de Villanueva con la réplica del gran telescopio de Herschel. Visitas guiadas con reserva.','Calle de Alfonso XII, 3',40.4084,-3.6876,'Retiro',1,5,75,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,true,array['familia','cultura','tranquilo']::text[],'https://www.openstreetmap.org/search?query=Real%20Observatorio%20de%20Madrid%2C%20Madrid',false),
('a131d956-2aac-55b7-af19-b46ba98279a7','Mirador de CentroCentro','mirador','Vistas de Cibeles y la Gran Vía desde la torre del Palacio de Cibeles.','Plaza de Cibeles, 1',40.4186,-3.6917,'Cortes',1,3,45,'{"sat":["10:30","19:00"],"sun":["10:30","19:00"]}'::jsonb,true,array['familia','cultura','fotogenico','lluvia']::text[],'https://www.openstreetmap.org/search?query=CentroCentro%20Palacio%20de%20Cibeles%2C%20Madrid',false),
('4ee1259f-bd8d-5dbf-ade9-10c8add123c0','Parque Quinta de los Molinos','parque','Almendros en flor a final de invierno, molinos de viento y un estanque.','Calle de Alcalá, 527',40.4439,-3.6275,'San Blas',0,0,75,'{"sat":["07:00","22:00"],"sun":["07:00","22:00"]}'::jsonb,false,array['naturaleza','familia','tranquilo','fotogenico']::text[],'https://www.openstreetmap.org/search?query=Parque%20Quinta%20de%20los%20Molinos%2C%20Madrid',false),
('1c4c99ce-60da-53af-a3c9-4bbee9954298','Parque Enrique Tierno Galván','parque','Colinas con vistas, columpios y el Planetario; buen sitio para ver anochecer.','Calle de Meneses, 4',40.3936,-3.6854,'Arganzuela',0,0,60,'{"sat":["07:00","23:00"],"sun":["07:00","23:00"]}'::jsonb,false,array['naturaleza','familia','niños','activo','atardecer']::text[],'https://www.openstreetmap.org/search?query=Parque%20Enrique%20Tierno%20Galv%C3%A1n%2C%20Madrid',false),
('db4a72ac-693b-51f6-af6a-d6a098e78ec9','Campo del Moro','parque','Jardines bajo el Palacio Real con pavos reales sueltos y la fuente de las Conchas.','Paseo de la Virgen del Puerto, s/n',40.4182,-3.7191,'Palacio',0,0,60,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,false,array['naturaleza','familia','tranquilo','pareja','fotogenico']::text[],'https://www.openstreetmap.org/search?query=Campo%20del%20Moro%2C%20Madrid',false),
('30e21565-4a1d-50e2-a17d-781bc92d77d7','Jardines de Sabatini','parque','Jardín geométrico junto al Palacio Real; bonito al caer la tarde.','Calle de Bailén, 2',40.4202,-3.7139,'Palacio',0,0,30,'{"sat":["09:00","21:00"],"sun":["09:00","21:00"]}'::jsonb,false,array['naturaleza','familia','tranquilo','atardecer','fotogenico']::text[],'https://www.openstreetmap.org/search?query=Jardines%20de%20Sabatini%2C%20Madrid',false),
('4c3dad7e-0cbe-56fc-a907-8875e2505bea','Parque de la Dehesa de la Villa','parque','Pinar con merenderos y uno de los atardeceres más bonitos del norte de Madrid.','Calle de Francos Rodríguez, s/n',40.4575,-3.7196,'Dehesa de la Villa',0,0,75,'{"sat":["00:00","23:59"],"sun":["00:00","23:59"]}'::jsonb,false,array['naturaleza','familia','tranquilo','atardecer']::text[],'https://www.openstreetmap.org/search?query=Dehesa%20de%20la%20Villa%2C%20Madrid',false),
('58ab2e70-d9c8-5774-a4ea-70314f72ed83','Parque Forestal de Valdebebas','parque','Gran parque forestal con rutas en bici, lago y miradores hacia la sierra.','Avenida de las Fuerzas Armadas, s/n',40.4909,-3.6317,'Hortaleza',0,0,90,'{"sat":["07:00","22:00"],"sun":["07:00","22:00"]}'::jsonb,false,array['naturaleza','familia','deporte','activo']::text[],'https://www.openstreetmap.org/search?query=Parque%20Forestal%20de%20Valdebebas%2C%20Madrid',false),
('d29725a3-4c42-558d-ac5c-b33b1424100d','Parque de Berlín','parque','Parque de barrio con zona infantil, estanques y fragmentos del Muro de Berlín.','Avenida de Ramón y Cajal, 2',40.4504,-3.6758,'Chamartín',0,0,45,'{"sat":["00:00","23:59"],"sun":["00:00","23:59"]}'::jsonb,false,array['naturaleza','familia','niños','tranquilo']::text[],'https://www.openstreetmap.org/search?query=Parque%20de%20Berl%C3%ADn%2C%20Madrid',false),
('bac21458-2c24-59c3-ac2b-f1202339e4f5','Parque Juan Pablo II','parque','Rosaleda, lagos y grandes áreas de juego para niños en Hortaleza.','Calle de Ayacucho, s/n',40.455,-3.6269,'Hortaleza',0,0,60,'{"sat":["07:00","23:00"],"sun":["07:00","23:00"]}'::jsonb,false,array['naturaleza','familia','niños','activo']::text[],'https://www.openstreetmap.org/search?query=Parque%20Juan%20Pablo%20II%2C%20Madrid',false),
('a578655d-93da-5f67-a62a-f572ca098931','Parque de Pradolongo','parque','Uno de los grandes parques del sur, con lago, praderas y zonas de juego.','Calle de Rafaela Ybarra, s/n',40.3752,-3.7063,'Usera',0,0,60,'{"sat":["07:00","23:00"],"sun":["07:00","23:00"]}'::jsonb,false,array['naturaleza','familia','niños','activo','deporte']::text[],'https://www.openstreetmap.org/search?query=Parque%20de%20Pradolongo%2C%20Madrid',false),
('72a40530-2717-5d9a-a0cf-3019dd0eddcf','Parque Lineal del Manzanares','parque','Paseos y carril bici junto al río, presididos por la escultura de la Dama del Manzanares.','La Dama del Manzanares, Avenida de los Rosales',40.3782,-3.6838,'Villaverde',0,0,75,'{"sat":["00:00","23:59"],"sun":["00:00","23:59"]}'::jsonb,false,array['naturaleza','familia','deporte','activo','alternativo']::text[],'https://www.openstreetmap.org/search?query=Parque%20Lineal%20del%20Manzanares%2C%20Madrid',false),
('61b7f9d6-b3f2-5b64-a621-7e26c42ed9c0','Quinta de la Fuente del Berro','parque','Jardín romántico escondido, con pavos reales, cascadas y estanques.','Calle de Enrique d''Almonte, 1',40.4227,-3.6613,'Salamanca',0,0,45,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,false,array['naturaleza','tranquilo','familia','pareja','fotogenico']::text[],'https://www.openstreetmap.org/search?query=Quinta%20de%20la%20Fuente%20del%20Berro%2C%20Madrid',false),
('d60d1523-6a1b-58d9-a45c-149be61a4c70','La Mallorquina','cafetería','Pastelería de 1894 famosa por sus napolitanas y su salón con vistas a Sol.','Puerta del Sol, 8',40.4167,-3.7043,'Sol',1,6,30,'{"sat":["08:30","21:00"],"sun":["08:30","21:00"]}'::jsonb,true,array['gastronomia','familia','niños','lluvia']::text[],'https://www.openstreetmap.org/search?query=La%20Mallorquina%20Puerta%20del%20Sol%2C%20Madrid',false),
('9fd4acdd-1135-5ed7-a4cf-23868678b68d','Taberna La Bola','restaurante','Cocido madrileño en puchero de barro desde 1870.','Calle de la Bola, 5',40.42,-3.7104,'Palacio',2,30,90,'{"sat":["13:00","23:30"],"sun":["13:00","16:30"]}'::jsonb,true,array['gastronomia','familia','cultura','lluvia']::text[],'https://www.openstreetmap.org/search?query=Taberna%20La%20Bola%2C%20Madrid',false),
('f4f91a92-6444-5502-a253-f5fd9cdad9dc','Café de Oriente','restaurante','Café-restaurante clásico frente al Palacio Real, con terraza en la plaza.','Plaza de Oriente, 2',40.4183,-3.7114,'Palacio',2,20,60,'{"sat":["09:00","23:30"],"sun":["09:00","23:30"]}'::jsonb,true,array['gastronomia','familia','pareja','lluvia']::text[],'https://www.openstreetmap.org/search?query=Caf%C3%A9%20de%20Oriente%2C%20Madrid',false),
('313471a8-9e7d-5957-a87e-b94f8fe22580','Casa Mingo','restaurante','Sidrería asturiana de 1888 con pollo asado y sidra, ideal para ir con niños.','Paseo de la Florida, 34',40.4251,-3.7254,'Moncloa',1,18,75,'{"sat":["11:00","23:30"],"sun":["11:00","23:30"]}'::jsonb,true,array['gastronomia','familia','niños','amigos','lluvia']::text[],'https://www.openstreetmap.org/search?query=Casa%20Mingo%2C%20Madrid',false),
('a1e8748f-f4e5-5acf-a4a9-1fe9c9da8a72','Casa Alberto','restaurante','Taberna de 1827 con rabo de toro, callos y croquetas caseras.','Calle de las Huertas, 18',40.4139,-3.7001,'Huertas',2,30,90,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['gastronomia','familia','cultura','lluvia']::text[],'https://www.openstreetmap.org/search?query=Casa%20Alberto%20Huertas%2C%20Madrid',false),
('bf9e6cf2-ee55-525f-a116-380f53a272de','Café Comercial','cafetería','Café histórico de 1887 con desayunos, menú y meriendas.','Glorieta de Bilbao, 7',40.4289,-3.7024,'Malasaña',1,15,60,'{"sat":["09:00","23:59"],"sun":["09:00","23:59"]}'::jsonb,true,array['gastronomia','familia','cultura','lluvia','tranquilo']::text[],'https://www.openstreetmap.org/search?query=Caf%C3%A9%20Comercial%2C%20Madrid',false),
('407a0015-3a53-5602-a00d-c36114cbcdb1','Mercado de San Antón','mercado','Mercado con puestos para picar en la planta alta y terraza en la azotea.','Calle de Augusto Figueroa, 24',40.422,-3.6977,'Chueca',2,20,75,'{"sat":["10:00","23:30"],"sun":["10:00","23:30"]}'::jsonb,true,array['gastronomia','mercadillos','familia','amigos','lluvia']::text[],'https://www.openstreetmap.org/search?query=Mercado%20de%20San%20Ant%C3%B3n%2C%20Madrid',false),
('99293a02-cfc4-5a34-a5f8-7198bd6bb3a9','Mercado de Barceló','mercado','Mercado de barrio moderno con puestos para comer algo el sábado por la mañana.','Calle de Barceló, 6',40.4269,-3.6988,'Malasaña',1,10,45,'{"sat":["09:00","14:30"]}'::jsonb,true,array['gastronomia','mercadillos','familia','lluvia']::text[],'https://www.openstreetmap.org/search?query=Mercado%20de%20Barcel%C3%B3%2C%20Madrid',false),
('2ec936fe-fdd7-55f4-ac42-d526b9e313ac','Mercado de Vallehermoso','mercado','Mercado de barrio con puestos de cocina de autor a precios razonables.','Calle de Vallehermoso, 36',40.434,-3.7084,'Chamberí',1,18,60,'{"sat":["10:00","23:00"],"sun":["12:00","16:30"]}'::jsonb,true,array['gastronomia','mercadillos','familia','amigos','lluvia']::text[],'https://www.openstreetmap.org/search?query=Mercado%20de%20Vallehermoso%2C%20Madrid',false),
('49c4b9a0-8073-56a3-ac39-871b98fd51cd','Mercado de la Paz','mercado','Mercado tradicional del barrio de Salamanca, famoso por su tortilla de patatas.','Calle de Ayala, 28',40.4276,-3.6857,'Salamanca',1,12,45,'{"sat":["09:00","15:00"]}'::jsonb,true,array['gastronomia','mercadillos','familia','lluvia']::text[],'https://www.openstreetmap.org/search?query=Mercado%20de%20la%20Paz%2C%20Madrid',false),
('b8984308-33e7-5664-a427-290bc4f36c00','Mercado de Chamartín','mercado','Mercado gourmet de barrio con barras para tomar el aperitivo.','Calle de Bolivia, 9',40.4573,-3.678,'Chamartín',2,15,45,'{"sat":["09:00","14:30"]}'::jsonb,true,array['gastronomia','mercadillos','familia','lluvia']::text[],'https://www.openstreetmap.org/search?query=Mercado%20de%20Chamart%C3%ADn%2C%20Madrid',false),
('67f6072d-d700-59a7-a4dd-1fff66737b04','Mercado de Maravillas','mercado','Uno de los mercados más grandes de Europa, con puestos de comida latinoamericana.','Calle de Bravo Murillo, 122',40.4491,-3.7038,'Tetuán',1,10,45,'{"sat":["09:00","14:30"]}'::jsonb,true,array['gastronomia','mercadillos','familia','alternativo','lluvia']::text[],'https://www.openstreetmap.org/search?query=Mercado%20de%20Maravillas%2C%20Madrid',false),
('514fe95e-acc3-555c-a08b-0b0760a9298e','Mercado de la Cebada','mercado','Mercado popular de La Latina; los sábados a mediodía se llena de puestos de marisco.','Plaza de la Cebada, 15',40.4111,-3.7098,'La Latina',1,12,45,'{"sat":["09:00","15:00"]}'::jsonb,true,array['gastronomia','mercadillos','familia','amigos','lluvia']::text[],'https://www.openstreetmap.org/search?query=Mercado%20de%20la%20Cebada%2C%20Madrid',false),
('562e07d9-23a2-5c89-a9b5-c27c172369b1','Real Monasterio de El Escorial','museo','Monasterio, palacio y panteón de reyes de Felipe II: basílica, biblioteca y salas de pintura. Cierra los lunes.','Avenida de Juan de Borbón y Battemberg, s/n, San Lorenzo de El Escorial',40.58917,-4.14778,'San Lorenzo de El Escorial',2,14,150,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,true,array['cultura','lluvia','fotogenico','pareja','familia','escapada']::text[],'https://www.patrimonionacional.es',false),
('5ea1ac5b-3f85-5b37-a75d-46f4d6278125','Silla de Felipe II','mirador','Rocas talladas en el Bosque de La Herrería con la mejor vista del monasterio; se sube a pie en unos 40 minutos.','Carretera M-505 hacia Robledo de Chavela, Bosque de La Herrería',40.56829,-4.15272,'El Escorial',0,0,45,'{"sat":["00:00","23:59"],"sun":["00:00","23:59"]}'::jsonb,false,array['naturaleza','atardecer','fotogenico','pareja','familia','tranquilo','escapada']::text[],'https://www.openstreetmap.org/search?query=Silla%20de%20Felipe%20II%2C%20El%20Escorial%2C%20Comunidad%20de%20Madrid',false),
('2175d866-1fb4-5cd6-adff-101e6a82aa9a','Mesones de la calle Floridablanca','restaurante','Mesones y terrazas frente al monasterio: carne de la sierra, setas en otoño y menú del día.','Calle de Floridablanca, San Lorenzo de El Escorial',40.5906,-4.1456,'San Lorenzo de El Escorial',2,28,90,'{"sat":["13:00","23:00"],"sun":["13:00","23:00"]}'::jsonb,true,array['gastronomia','familia','pareja','amigos','escapada']::text[],'https://www.openstreetmap.org/search?query=Calle%20de%20Floridablanca%2C%20San%20Lorenzo%20de%20El%20Escorial%2C%20Comunidad%20de%20Madrid',false),
('2b358a44-1bba-5e8f-a90c-298e84567c6c','Palacio Real de Aranjuez','museo','Palacio de primavera de los Borbones, con el Gabinete de Porcelana y salas de época. Cierra los lunes.','Plaza de Parejas, s/n, Aranjuez',40.03636,-3.60818,'Aranjuez',1,10,90,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,true,array['cultura','lluvia','fotogenico','pareja','familia','escapada']::text[],'https://www.patrimonionacional.es',false),
('2c39243c-8934-52f3-ad22-5e7bfe2e5c30','Jardín del Príncipe','parque','Jardín enorme junto al Tajo, con estanques, la Casa del Labrador y paseos arbolados para ir en bici.','Calle de la Reina, s/n, Aranjuez',40.0411,-3.58966,'Aranjuez',0,0,90,'{"sat":["08:00","18:30"],"sun":["08:00","18:30"]}'::jsonb,false,array['naturaleza','familia','niños','pareja','tranquilo','activo','escapada']::text[],'https://www.openstreetmap.org/search?query=Jard%C3%ADn%20del%20Pr%C3%ADncipe%2C%20Aranjuez%2C%20Comunidad%20de%20Madrid',false),
('6774683d-5cae-5466-ab28-7124ef2b50cc','Jardín de la Isla','parque','Jardín renacentista entre el Tajo y la ría, con fuentes mitológicas junto al palacio.','Plaza de Parejas, s/n, Aranjuez',40.03973,-3.61101,'Aranjuez',0,0,45,'{"sat":["08:00","18:30"],"sun":["08:00","18:30"]}'::jsonb,false,array['naturaleza','tranquilo','pareja','fotogenico','escapada']::text[],'https://www.openstreetmap.org/search?query=Jard%C3%ADn%20de%20la%20Isla%2C%20Aranjuez%2C%20Comunidad%20de%20Madrid',false),
('1e2e0b4b-979d-5ac0-abe2-eb0bc22ca6cc','Museo de Falúas Reales','museo','Las embarcaciones de recreo de los reyes en el Tajo, con la falúa dorada de Carlos IV.','Calle de la Reina, s/n, Aranjuez',40.04299,-3.60202,'Aranjuez',1,5,40,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,true,array['cultura','familia','niños','lluvia','escapada']::text[],'https://www.patrimonionacional.es',false),
('24196efd-b9da-58b2-a4b6-f2ab26dc102e','Restaurantes de la plaza de San Antonio','restaurante','Soportales y terrazas donde probar fresones y espárragos de Aranjuez en temporada.','Plaza de San Antonio, Aranjuez',40.0347,-3.6055,'Aranjuez',2,25,90,'{"sat":["13:00","23:00"],"sun":["13:00","23:00"]}'::jsonb,true,array['gastronomia','familia','pareja','amigos','escapada']::text[],'https://www.openstreetmap.org/search?query=Plaza%20de%20San%20Antonio%2C%20Aranjuez%2C%20Comunidad%20de%20Madrid',false),
('49f20ef8-6c88-5b0e-abda-23b3ea1d331d','Universidad de Alcalá (Colegio de San Ildefonso)','museo','Fachada plateresca, tres patios y el Paraninfo donde se entrega el Premio Cervantes; visitas guiadas cada hora.','Plaza de San Diego, s/n, Alcalá de Henares',40.48286,-3.36307,'Alcalá de Henares',1,6,60,'{"sat":["11:00","19:00"],"sun":["11:00","19:00"]}'::jsonb,true,array['cultura','fotogenico','lluvia','pareja','escapada']::text[],'https://www.uah.es',false),
('395fa9b1-8322-5e9a-a22e-dd96060640c1','Museo Casa Natal de Cervantes','museo','Casa-museo que recrea una vivienda del siglo XVI; en la puerta, el banco de Don Quijote y Sancho. Gratis.','Calle Mayor, 48, Alcalá de Henares',40.48212,-3.36702,'Alcalá de Henares',0,0,45,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,true,array['cultura','familia','lluvia','tranquilo','escapada']::text[],'https://www.openstreetmap.org/search?query=Museo%20Casa%20Natal%20de%20Cervantes%2C%20Alcal%C3%A1%20de%20Henares%2C%20Comunidad%20de%20Madrid',false),
('65f4e962-e464-589c-a5b2-4d8b626b6ffc','Calle Mayor y plaza de Cervantes','paseo','Una de las calles porticadas más largas de España, con cigüeñas en los campanarios y la plaza de Cervantes al final.','Plaza de Cervantes, Alcalá de Henares',40.4823,-3.3642,'Alcalá de Henares',0,0,45,'{"sat":["00:00","23:59"],"sun":["00:00","23:59"]}'::jsonb,false,array['cultura','familia','pareja','fotogenico','tranquilo','escapada']::text[],'https://www.openstreetmap.org/search?query=Plaza%20de%20Cervantes%2C%20Alcal%C3%A1%20de%20Henares%2C%20Comunidad%20de%20Madrid',false),
('12d89d68-452d-5be4-a041-f1efa844cfce','Bares de tapas del centro de Alcalá','bar','En Alcalá cada caña viene con una tapa generosa: buena ruta de bares por el casco histórico.','Calle Mayor y alrededores, Alcalá de Henares',40.4822,-3.3655,'Alcalá de Henares',1,15,75,'{"sat":["12:00","23:59"],"sun":["12:00","23:59"]}'::jsonb,true,array['gastronomia','amigos','pareja','escapada']::text[],'https://www.openstreetmap.org/search?query=Calle%20Mayor%2C%20Alcal%C3%A1%20de%20Henares%2C%20Comunidad%20de%20Madrid',false),
('95ddbf99-cc21-5ec1-afb2-1c14413c9764','Plaza Mayor de Chinchón','paseo','Plaza medieval de balcones de madera que se convierte en coso taurino y en belén viviente en Navidad.','Plaza Mayor, Chinchón',40.14011,-3.42254,'Chinchón',0,0,45,'{"sat":["00:00","23:59"],"sun":["00:00","23:59"]}'::jsonb,false,array['cultura','fotogenico','pareja','familia','tranquilo','escapada']::text[],'https://www.openstreetmap.org/search?query=Plaza%20Mayor%2C%20Chinch%C3%B3n%2C%20Comunidad%20de%20Madrid',false),
('36b2620c-0855-5869-a6eb-79d7ec3b9989','Castillo de los Condes de Chinchón','mirador','Castillo del siglo XVI que solo se ve por fuera; subir hasta él regala vistas del pueblo al atardecer.','Calle del Castillo, Chinchón',40.13631,-3.42419,'Chinchón',0,0,30,'{"sat":["00:00","23:59"],"sun":["00:00","23:59"]}'::jsonb,false,array['atardecer','fotogenico','tranquilo','pareja','escapada']::text[],'https://www.openstreetmap.org/search?query=Castillo%20de%20los%20Condes%2C%20Chinch%C3%B3n%2C%20Comunidad%20de%20Madrid',false),
('a001cba7-28d9-51a8-a5f2-5cfde43f1ffa','Mesones de la plaza de Chinchón','restaurante','Balcones sobre la plaza para comer cordero asado y sopa castellana, y probar el anís de Chinchón.','Plaza Mayor, Chinchón',40.1404,-3.4229,'Chinchón',2,30,105,'{"sat":["13:00","23:00"],"sun":["13:00","23:00"]}'::jsonb,true,array['gastronomia','familia','pareja','amigos','escapada']::text[],'https://www.openstreetmap.org/search?query=Plaza%20Mayor%2C%20Chinch%C3%B3n%2C%20Comunidad%20de%20Madrid',false),
('665601e5-2351-5cbe-a302-2aa005dc5905','Castillo de Manzanares el Real','museo','Castillo del siglo XV muy bien conservado, con tapices, adarve y el embalse de Santillana a sus pies.','Castillo de los Mendoza, Manzanares el Real',40.72722,-3.86222,'Manzanares el Real',1,5,75,'{"sat":["10:00","17:30"],"sun":["10:00","17:30"]}'::jsonb,true,array['cultura','familia','niños','fotogenico','lluvia','escapada']::text[],'https://www.openstreetmap.org/search?query=Castillo%20de%20los%20Mendoza%2C%20Manzanares%20el%20Real%2C%20Comunidad%20de%20Madrid',false),
('d8e64e55-6694-5675-abf5-6aba4179d074','La Pedriza','parque','Granito, pozas y rutas para todos los niveles, como la de la Charca Verde. El aparcamiento se llena pronto.','Parque Regional de la Cuenca Alta del Manzanares (acceso por Canto Cochino)',40.7552,-3.889,'Manzanares el Real',0,0,180,'{"sat":["08:00","20:00"],"sun":["08:00","20:00"]}'::jsonb,false,array['naturaleza','activo','deporte','familia','fotogenico','amigos','escapada']::text[],'https://www.openstreetmap.org/search?query=Canto%20Cochino%2C%20Manzanares%20el%20Real%2C%20Comunidad%20de%20Madrid',false),
('ecd50909-8b66-59f9-ae21-2418621d22ee','Restaurantes del centro de Manzanares el Real','restaurante','Asadores y terrazas con vistas al castillo para reponer fuerzas después de La Pedriza.','Plaza del Pueblo y alrededores, Manzanares el Real',40.7262,-3.8607,'Manzanares el Real',2,22,90,'{"sat":["13:00","23:00"],"sun":["13:00","23:00"]}'::jsonb,true,array['gastronomia','familia','amigos','escapada']::text[],'https://www.openstreetmap.org/search?query=Manzanares%20el%20Real%2C%20Comunidad%20de%20Madrid',false),
('cf5cefd0-e578-58cd-a130-b3ed7f65b2a2','Calzada romana de la Fuenfría','parque','Ruta entre pinos por la antigua calzada que cruzaba la sierra, con el puente del Descalzo a mitad de camino.','Puente del Descalzo, valle de la Fuenfría, Cercedilla',40.775,-4.0662,'Cercedilla',0,0,150,'{"sat":["08:00","20:00"],"sun":["08:00","20:00"]}'::jsonb,false,array['naturaleza','activo','deporte','cultura','amigos','escapada']::text[],'https://www.openstreetmap.org/search?query=Calzada%20romana%2C%20Cercedilla%2C%20Comunidad%20de%20Madrid',false),
('a837d128-425e-5a47-add8-93add7707e0d','Área recreativa de Las Dehesas','parque','Pinar con merenderos, arroyos y el centro de visitantes del valle; plan fácil con niños.','Carretera de Las Dehesas, Cercedilla',40.7585,-4.064,'Cercedilla',0,0,90,'{"sat":["08:00","20:00"],"sun":["08:00","20:00"]}'::jsonb,false,array['naturaleza','familia','niños','tranquilo','escapada']::text[],'https://www.openstreetmap.org/search?query=Las%20Dehesas%2C%20Cercedilla%2C%20Comunidad%20de%20Madrid',false),
('68683142-aedd-5564-a498-6956ad9e12e8','Restaurantes del centro de Cercedilla','restaurante','Cocina de sierra, judiones y carne a la brasa cerca de la estación.','Centro de Cercedilla',40.738,-4.062,'Cercedilla',2,22,90,'{"sat":["13:00","23:00"],"sun":["13:00","23:00"]}'::jsonb,true,array['gastronomia','familia','amigos','escapada']::text[],'https://www.openstreetmap.org/search?query=Cercedilla%2C%20Comunidad%20de%20Madrid',false),
('5d78b138-8291-525c-a42a-217e78ee97ff','Monasterio de El Paular','museo','Cartuja del siglo XIV con un retablo gótico de alabastro y un gran claustro; visitas guiadas en horarios fijos.','Carretera M-604, km 26,5, Rascafría',40.88877,-3.88746,'Rascafría',1,6,60,'{"sat":["11:00","18:00"],"sun":["11:00","18:00"]}'::jsonb,true,array['cultura','tranquilo','lluvia','pareja','escapada']::text[],'https://www.openstreetmap.org/search?query=Monasterio%20de%20El%20Paular%2C%20Rascafr%C3%ADa%2C%20Comunidad%20de%20Madrid',false),
('620132ab-e99b-5227-a3f1-8634b7f00eb1','Arboreto Giner de los Ríos','parque','Pequeño bosque de árboles de toda la península junto al río Lozoya.','Junto al Monasterio de El Paular, Rascafría',40.8869,-3.8858,'Rascafría',0,0,45,'{"sat":["10:00","18:00"],"sun":["10:00","18:00"]}'::jsonb,false,array['naturaleza','tranquilo','familia','pareja','escapada']::text[],'https://www.openstreetmap.org/search?query=Arboreto%20Giner%20de%20los%20R%C3%ADos%2C%20Rascafr%C3%ADa%2C%20Comunidad%20de%20Madrid',false),
('eaf5e508-688f-5753-a566-d4df8f0c7325','Puente del Perdón y Las Presillas','parque','Puente medieval y praderas junto al Lozoya; en verano, piscinas naturales de Las Presillas.','Carretera M-604, junto al río Lozoya, Rascafría',40.8871,-3.8864,'Rascafría',0,0,60,'{"sat":["08:00","20:00"],"sun":["08:00","20:00"]}'::jsonb,false,array['naturaleza','familia','niños','tranquilo','escapada']::text[],'https://www.openstreetmap.org/search?query=Puente%20del%20Perd%C3%B3n%2C%20Rascafr%C3%ADa%2C%20Comunidad%20de%20Madrid',false),
('9c3ccf14-bf0f-55c2-add5-6fc7b1b7037f','Restaurantes de Rascafría','restaurante','Carne de la sierra y cocina casera en el pueblo, a dos kilómetros del monasterio.','Plaza de la Villa y alrededores, Rascafría',40.9045,-3.879,'Rascafría',2,24,90,'{"sat":["13:00","23:00"],"sun":["13:00","23:00"]}'::jsonb,true,array['gastronomia','familia','pareja','escapada']::text[],'https://www.openstreetmap.org/search?query=Rascafr%C3%ADa%2C%20Comunidad%20de%20Madrid',false),
('41dc5ac9-5d24-5e47-a71a-fd0554563b49','Murallas de Buitrago','paseo','Recinto amurallado medieval abrazado por un meandro del río Lozoya; el paseo junto al río lo rodea.','Recinto amurallado, Buitrago del Lozoya',40.9962,-3.6352,'Buitrago del Lozoya',0,0,60,'{"sat":["00:00","23:59"],"sun":["00:00","23:59"]}'::jsonb,false,array['cultura','fotogenico','tranquilo','familia','pareja','escapada']::text[],'https://www.openstreetmap.org/search?query=Muralla%20de%20Buitrago%20del%20Lozoya%2C%20Comunidad%20de%20Madrid',false),
('a74b94db-d4e5-5417-a97d-f71c606e5c33','Museo Picasso (Colección Eugenio Arias)','museo','Obras que Picasso regaló a su barbero y amigo, Eugenio Arias, natural de Buitrago. Gratis.','Plaza de Picasso, 1, Buitrago del Lozoya',40.9935,-3.6369,'Buitrago del Lozoya',0,0,40,'{"sat":["10:00","14:00"],"sun":["10:00","14:00"]}'::jsonb,true,array['cultura','tranquilo','lluvia','escapada']::text[],'https://www.openstreetmap.org/search?query=Museo%20Picasso%2C%20Buitrago%20del%20Lozoya%2C%20Comunidad%20de%20Madrid',false),
('32ea5cb0-0e56-500d-a98a-6317a9ac4ab2','Restaurantes de Buitrago','restaurante','Asadores y mesones junto a la muralla, con cordero y cochinillo.','Calle Real y alrededores, Buitrago del Lozoya',40.9945,-3.6362,'Buitrago del Lozoya',2,22,90,'{"sat":["13:00","23:00"],"sun":["13:00","23:00"]}'::jsonb,true,array['gastronomia','familia','pareja','escapada']::text[],'https://www.openstreetmap.org/search?query=Buitrago%20del%20Lozoya%2C%20Comunidad%20de%20Madrid',false),
('73b02ca3-9bfd-5c27-a312-0493ccb96022','Patones de Arriba','paseo','Pueblo de pizarra colgado de la ladera, peatonal y empinado; cuenta la leyenda que tuvo su propio rey.','Patones de Arriba, Patones',40.86598,-3.4929,'Patones',0,0,60,'{"sat":["00:00","23:59"],"sun":["00:00","23:59"]}'::jsonb,false,array['cultura','fotogenico','tranquilo','pareja','familia','escapada']::text[],'https://www.openstreetmap.org/search?query=Patones%20de%20Arriba%2C%20Comunidad%20de%20Madrid',false),
('10718412-8a90-5a72-a801-4794b81a3364','Restaurantes de Patones de Arriba','restaurante','Casas de piedra convertidas en restaurantes; conviene reservar el fin de semana.','Calle del Ayuntamiento y alrededores, Patones de Arriba',40.8656,-3.4924,'Patones',2,28,105,'{"sat":["13:00","23:00"],"sun":["13:00","23:00"]}'::jsonb,true,array['gastronomia','pareja','amigos','familia','escapada']::text[],'https://www.openstreetmap.org/search?query=Patones%20de%20Arriba%2C%20Comunidad%20de%20Madrid',false),
('2d29a921-5a61-5f7b-a3cc-b66b02d27897','Teatro Real','teatro','Teatro de la ópera frente al Palacio Real; «El Real Junior» programa ópera y conciertos para niños y familias.','Plaza de Isabel II, s/n',40.4182,-3.7104,'Palacio',3,25,120,'{"sat":["11:00","22:00"],"sun":["11:00","22:00"]}'::jsonb,true,array['cultura','espectaculo','familia','niños','pareja','lluvia','por-confirmar']::text[],'https://www.teatroreal.es',false),
('a0091b14-1d2f-5ffd-a44a-eaf50d8c6435','Teatro de la Zarzuela','teatro','El templo del género lírico español, con funciones familiares en algunas temporadas.','Calle de Jovellanos, 4',40.4172,-3.6968,'Cortes',2,20,120,'{"sat":["12:00","22:00"],"sun":["12:00","22:00"]}'::jsonb,true,array['cultura','espectaculo','familia','pareja','lluvia','por-confirmar']::text[],'https://teatrodelazarzuela.inaem.gob.es',false),
('27c4fd69-e50f-5904-ab48-a2b4722f0dc3','Teatro Circo Price','teatro','La pista de circo de Madrid: espectáculos de circo contemporáneo y el clásico Circo Price en Navidad.','Ronda de Atocha, 35',40.4058,-3.6986,'Embajadores',2,18,100,'{"sat":["12:00","21:00"],"sun":["12:00","21:00"]}'::jsonb,true,array['cultura','espectaculo','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.teatrocircoprice.es',false),
('94254dd0-9167-59f2-a7d7-a666be93aa3b','Teatros del Canal','teatro','Teatro, danza y espectáculos familiares de la Comunidad de Madrid junto a Canal.','Calle de Cea Bermúdez, 1',40.4384,-3.7051,'Chamberí',2,18,100,'{"sat":["12:00","22:00"],"sun":["12:00","22:00"]}'::jsonb,true,array['cultura','espectaculo','familia','niños','lluvia','por-confirmar']::text[],'https://www.teatroscanal.com',false),
('2668a2a5-f057-590b-a2b8-269c2d66d1dd','Teatro Lope de Vega','teatro','Gran teatro de musicales en plena Gran Vía; mira la cartelera, muchos títulos son para toda la familia.','Gran Vía, 57',40.4219,-3.7088,'Centro',3,45,150,'{"sat":["12:00","22:30"],"sun":["12:00","22:30"]}'::jsonb,true,array['cultura','espectaculo','familia','niños','pareja','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Teatro%20Lope%20de%20Vega%2C%20Madrid',false),
('abfda696-49c0-5bcd-a946-909db4e7073e','Teatro Coliseum','teatro','Uno de los grandes teatros de musicales de la Gran Vía, en el edificio Coliseum.','Gran Vía, 78',40.4233,-3.7104,'Centro',3,45,150,'{"sat":["12:00","22:30"],"sun":["12:00","22:30"]}'::jsonb,true,array['cultura','espectaculo','familia','pareja','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Teatro%20Coliseum%2C%20Madrid',false),
('4cb0c584-2ea3-57f4-ada0-cfc445da2aed','Teatro Infanta Isabel','teatro','Teatro centenario junto a Chueca; mira su cartelera, alterna comedia con funciones para público familiar.','Calle del Barquillo, 24',40.4223,-3.6955,'Chueca',2,20,90,'{"sat":["12:00","22:00"],"sun":["12:00","22:00"]}'::jsonb,true,array['cultura','espectaculo','familia','niños','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Teatro%20Infanta%20Isabel%2C%20Madrid',false),
('fe4113cd-735c-5359-a3e5-dbc91c344c7e','Teatro Alfil','teatro','Sala de comedia, humor y magia en Malasaña; mira qué funciones son para todos los públicos.','Calle del Pez, 10',40.4232,-3.7044,'Malasaña',2,18,90,'{"sat":["12:00","22:30"],"sun":["12:00","22:30"]}'::jsonb,true,array['cultura','espectaculo','magia','familia','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Teatro%20Alfil%2C%20Madrid',false),
('f4beb1a4-4c5d-5f74-a368-801d93eef81c','Teatro Sanpol','teatro infantil','El teatro de los cuentos: musicales infantiles de la compañía La Bicicleta casi todo el año (coordenadas aprox.).','Calle de San Pol de Mar, 1',40.4238,-3.7236,'Moncloa',2,14,75,'{"sat":["12:00","19:00"],"sun":["12:00","19:00"]}'::jsonb,true,array['niños','familia','espectaculo','cultura','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Teatro%20Sanpol%2C%20Madrid',false),
('d71bfcc6-e660-574b-aadf-30b54be9c6ca','Teatro de Títeres de El Retiro','teatro infantil','Títeres gratis sábados y domingos a las 12:30. La entrada gratuita se descarga el viernes desde las 10:00 (coordenadas aprox.).','Parque del Retiro, junto a La Chopera',40.41,-3.6846,'Retiro',0,0,60,'{"sat":["12:00","13:30"],"sun":["12:00","13:30"]}'::jsonb,false,array['niños','familia','espectaculo','titeres','cultura','naturaleza']::text[],'https://www.openstreetmap.org/search?query=Teatro%20de%20T%C3%ADteres%20de%20El%20Retiro%2C%20Madrid',false),
('bc68eab3-07f8-53f4-a566-90f30aff1ac2','Teatro Arlequín Gran Vía','teatro infantil','Sala junto a Gran Vía con musicales infantiles, magia y comedia (coordenadas aprox.).','Calle de San Bernardo, 5',40.4213,-3.7076,'Centro',2,15,75,'{"sat":["12:00","21:00"],"sun":["12:00","21:00"]}'::jsonb,true,array['niños','familia','espectaculo','magia','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Teatro%20Arlequ%C3%ADn%20Gran%20V%C3%ADa%2C%20Madrid',false),
('ef1bdd3f-e7d9-55d5-aa0c-c52b3ece5841','La Escalera de Jacob','magia','Sala pequeña de Lavapiés con magia de cerca y teatro para bebés y niños los fines de semana (coordenadas aprox.).','Calle de Lavapiés, 9',40.4113,-3.7028,'Lavapiés',1,12,75,'{"sat":["12:00","22:00"],"sun":["12:00","22:00"]}'::jsonb,true,array['magia','espectaculo','niños','familia','alternativo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=La%20Escalera%20de%20Jacob%2C%20Madrid',false),
('cffd2f11-075b-59b3-ade5-bfee3c99a6e7','Teatro Luchana','magia','Teatro con espectáculos de magia para niños y familias los fines de semana (coordenadas aprox.).','Calle de Luchana, 38',40.4309,-3.6997,'Chamberí',1,14,70,'{"sat":["12:00","21:00"],"sun":["12:00","21:00"]}'::jsonb,true,array['magia','espectaculo','niños','familia','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Teatro%20Luchana%2C%20Madrid',false),
('068cb92e-e725-5ced-aa24-21c38a8cdbba','Casita Museo de Ratón Pérez','ocio infantil','El pequeño museo de la casa del Ratoncito Pérez, junto a Sol (coordenadas aprox.).','Calle del Arenal, 8',40.4171,-3.7058,'Sol',1,5,30,'{"sat":["11:00","19:00"],"sun":["11:00","19:00"]}'::jsonb,true,array['niños','familia','cultura','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Casita%20Museo%20de%20Rat%C3%B3n%20P%C3%A9rez%2C%20Madrid',false),
('3b91b55d-e233-5387-a007-10bf70d1172e','Hermético Escape Rooms','escape room','Salas de escape con opción «plan en familia»; desde 25 € por jugador según el grupo. Reserva antes (coordenadas aprox.).','Calle de Santa Engracia, 15',40.43,-3.6988,'Chamberí',2,25,75,'{"sat":["11:00","22:00"],"sun":["11:00","22:00"]}'::jsonb,true,array['escape','familia','amigos','activo','lluvia','por-confirmar']::text[],'https://hermetico.es',false),
('98b281f2-c339-573e-a009-d6830e86f79b','Cine Doré','cine','La sala de la Filmoteca Española, en un edificio modernista; ciclos de clásicos a precio muy bajo.','Calle de Santa Isabel, 3',40.4117,-3.699,'Lavapiés',1,4,120,'{"sat":["16:00","23:00"],"sun":["16:00","23:00"]}'::jsonb,true,array['cine','cultura','familia','pareja','solo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cine%20Dor%C3%A9%2C%20Madrid',false),
('a4bf3c2b-0a2c-59df-ad49-64b8c2bba0f9','Cines Callao','cine','Cine histórico de la plaza de Callao, con estrenos y pantallas gigantes en la fachada.','Plaza del Callao, 3',40.42,-3.7061,'Centro',2,10,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','pareja','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cines%20Callao%2C%20Madrid',false),
('63c56d0b-d223-528a-a16b-d193ff4213ff','Cine Capitol','cine','Gran sala de estrenos en el edificio Carrión, el del cartel de Schweppes.','Gran Vía, 41',40.4205,-3.7066,'Centro',2,10,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','pareja','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cine%20Capitol%2C%20Madrid',false),
('29cc5f83-eedd-5f2a-a021-7275949655b9','Cines Ideal','cine','Multicine junto a Tirso de Molina con películas en versión original.','Calle del Doctor Cortezo, 6',40.4137,-3.7039,'Sol',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','cultura','amigos','pareja','solo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cines%20Ideal%2C%20Madrid',false),
('7247b62e-9337-5388-add6-f24f26e506ed','Cineteca Madrid','cine','Cine de autor y documental en Matadero; revisa su programación para público familiar (coordenadas aprox.).','Plaza de Legazpi, 8 (Matadero Madrid)',40.3915,-3.697,'Arganzuela',1,4,110,'{"sat":["12:00","23:00"],"sun":["12:00","23:00"]}'::jsonb,true,array['cine','cultura','familia','niños','alternativo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cineteca%20Madrid%2C%20Madrid',false),
('661ef559-1529-5b2c-a910-fe88cf63338c','Kinépolis Ciudad de la Imagen','cine','Uno de los mayores complejos de cine de Europa, con decenas de salas, en Pozuelo de Alarcón.','Ciudad de la Imagen, Pozuelo de Alarcón',40.3946,-3.795,'Pozuelo de Alarcón',2,10,130,'{"sat":["12:00","23:59"],"sun":["12:00","23:59"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Kin%C3%A9polis%20Ciudad%20de%20la%20Imagen%2C%20Madrid',false),
('eefcef34-cdd9-56fe-ac52-368e8410c82d','Bowling Chamartín','bolera','Bolera clásica dentro de la estación de Chamartín.','Estación de Chamartín, s/n',40.4722,-3.6822,'Chamartín',1,8,75,'{"sat":["11:00","23:59"],"sun":["11:00","23:59"]}'::jsonb,true,array['bolos','familia','niños','amigos','activo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Bowling%20Chamart%C3%ADn%2C%20Madrid',false),
('533e206c-7764-55d8-a0e0-f97acdd86ca0','Bowling Ilusiona Plenilunio','bolera','Bolera en el centro comercial Plenilunio (coordenadas aprox.).','Calle de Aracne, 3 (C. C. Plenilunio)',40.4466,-3.5868,'San Blas',1,8,75,'{"sat":["11:00","23:59"],"sun":["11:00","23:59"]}'::jsonb,true,array['bolos','familia','niños','amigos','activo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Centro%20Comercial%20Plenilunio%2C%20Madrid',false),
('7be5a352-6536-582f-ac14-2d2f90422cf3','Bowling Ilusiona Islazul','bolera','Bolera en el centro comercial Islazul, en Carabanchel.','Calle de la Calderilla, 1 (C. C. Islazul)',40.3638,-3.7375,'Carabanchel',1,8,75,'{"sat":["11:00","23:59"],"sun":["11:00","23:59"]}'::jsonb,true,array['bolos','familia','niños','amigos','activo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Centro%20Comercial%20Islazul%2C%20Madrid',false),
('ee463c95-dd9b-5d8d-a4f9-28754b50a4d7','Parque Warner Madrid','parque temático','Parque temático de Warner Bros. con montañas rusas, zona infantil y espectáculos; cierra entre mediados de enero y finales de febrero, mira el calendario.','San Martín de la Vega',40.2317,-3.5943,'San Martín de la Vega',4,45,360,'{"sat":["11:00","19:00"],"sun":["11:00","19:00"]}'::jsonb,false,array['escapada','atracciones','familia','niños','amigos','activo','dia-completo','temporada-3-12','por-confirmar']::text[],'https://www.parquewarner.com',false),
('914f64ec-5010-53f2-a85c-908dc2948ede','Madrid SnowZone','ocio','Pista de nieve cubierta todo el año en Xanadú, para esquiar, hacer snow y jugar en la nieve.','C. C. Madrid Xanadú, Arroyomolinos',40.2992,-3.9275,'Arroyomolinos',3,35,120,'{"sat":["10:00","22:00"],"sun":["10:00","22:00"]}'::jsonb,true,array['escapada','familia','niños','amigos','activo','deporte','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Madrid%20SnowZone%20Xanad%C3%BA%2C%20Madrid',false),
('ecee6cf7-a659-5c6d-afd0-97a89081bf47','Atlantis Aquarium Madrid','acuario','Acuario dentro de Xanadú. Abre a diario de 12:00 a 20:00 (puede cambiar en festivos).','Calle Puerto de Navacerrada (C. C. Madrid Xanadú, puerta 4), Arroyomolinos',40.2992,-3.9275,'Arroyomolinos',2,18,90,'{"sat":["12:00","20:00"],"sun":["12:00","20:00"]}'::jsonb,true,array['escapada','animales','familia','niños','naturaleza','lluvia','por-confirmar']::text[],'https://www.atlantisaquarium-madrid.es',false),
('63b5e7d9-2630-53c0-a060-7fdb87cc8835','Parque Europa','parque','Gran parque con réplicas de monumentos europeos, lago y zonas infantiles.','Torrejón de Ardoz',40.4469,-3.4528,'Torrejón de Ardoz',0,0,150,'{"sat":["10:00","20:00"],"sun":["10:00","20:00"]}'::jsonb,false,array['escapada','naturaleza','familia','niños','atracciones','fotogenico','por-confirmar']::text[],'http://www.parqueeuropa.es',false),
('9cf54ca0-01cc-5625-a7db-47eb49cb863a','Parque Warner Beach','parque acuático','Parque acuático junto a Parque Warner; abre en verano, de junio a septiembre (ubicación aprox.).','Junto a Parque Warner, San Martín de la Vega',40.229,-3.596,'San Martín de la Vega',3,30,300,'{"sat":["11:00","19:00"],"sun":["11:00","19:00"]}'::jsonb,false,array['escapada','agua','atracciones','familia','niños','amigos','activo','dia-completo','temporada-6-9','por-confirmar']::text[],'https://www.parquewarner.com',false),
('16456b7e-3542-5606-a242-d79eed3aa659','Aquópolis Villanueva de la Cañada','parque acuático','Toboganes, piscina de olas y zona infantil; abre de mediados de junio a principios de septiembre (ubicación aprox.).','Villanueva de la Cañada',40.442,-4.007,'Villanueva de la Cañada',3,25,300,'{"sat":["11:00","19:00"],"sun":["11:00","19:00"]}'::jsonb,false,array['escapada','agua','atracciones','familia','niños','amigos','activo','dia-completo','temporada-6-9','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Aqu%C3%B3polis%20Villanueva%20de%20la%20Ca%C3%B1ada%2C%20Madrid',false),
('25fd317c-382d-54e3-a790-a0a94852ff15','Safari Madrid','zoo','Safari en tu propio coche entre leones, jirafas y elefantes, más exhibición de rapaces y reptilario. Abre todos los días de 10:30 a 18:00; entrada desde 23 € (niños de 3 a 10, 18 €) (ubicación aprox.).','Carretera Navalcarnero-Cadalso de los Vidrios, km 22, Aldea del Fresno',40.3205,-4.2155,'Aldea del Fresno',2,23,270,'{"sat":["10:30","18:00"],"sun":["10:30","18:00"]}'::jsonb,false,array['escapada','animales','familia','niños','naturaleza','dia-completo']::text[],'https://www.safarimadrid.com',false),
('c0fe882a-e805-5e70-ad8b-4c9725c02560','El Bosque Encantado y Dinolandia','parque temático','Jardín botánico con cientos de figuras vegetales y, dentro, Dinolandia: dinosaurios robóticos a tamaño real. Espectáculo de luz los fines de semana al anochecer (ubicación aprox.).','San Martín de Valdeiglesias',40.353,-4.382,'San Martín de Valdeiglesias',2,18,180,'{"sat":["10:30","19:00"],"sun":["10:30","19:00"]}'::jsonb,false,array['escapada','naturaleza','familia','niños','fotogenico','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=El%20Bosque%20Encantado%20San%20Mart%C3%ADn%20de%20Valdeiglesias%2C%20Madrid',false),
('778ffb06-2c41-510b-a541-6bc7e913e884','Aventura Amazonia Cercedilla','parque de aventura','Circuitos y tirolinas entre los pinos. En invierno, fines de semana y festivos de 10:30 a 18:00; adultos 23 €, junior 21 €, niños (desde 6 años) 18 € (ubicación aprox.).','Carretera de las Dehesas (M-966), km 3,9, Cercedilla',40.758,-4.057,'Cercedilla',2,21,180,'{"sat":["10:30","18:00"],"sun":["10:30","18:00"]}'::jsonb,false,array['escapada','naturaleza','activo','deporte','familia','niños','amigos']::text[],'https://www.aventura-amazonia.com',false),
('89679662-96b6-56b0-ae7c-05f101949fe8','De Pino a Pino','parque de aventura','Parque de aventura en los árboles en el valle de la Barranca, con circuitos desde 5 años. Reserva antes (ubicación aprox.).','Valle de la Barranca, s/n, Navacerrada',40.748,-4.013,'Navacerrada',2,22,180,'{"sat":["10:30","18:00"],"sun":["10:30","18:00"]}'::jsonb,false,array['escapada','naturaleza','activo','deporte','familia','niños','amigos','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=De%20Pino%20a%20Pino%20Navacerrada%2C%20Madrid',false),
('c312e793-9dbd-5918-ae86-c3503729febe','Golem Madrid','cine','Cine de versión original en la calle de los cines de Plaza de España. (ubicación aprox.)','Calle de Martín de los Heros, 14',40.4247,-3.7146,'Argüelles',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','cultura','solo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Golem%20Madrid%2C%20Madrid',false),
('ad0ba1d3-2482-5842-ac53-8d2f73f767cc','Renoir Plaza de España','cine','Multicine de versión original junto a Plaza de España. (ubicación aprox.)','Calle de Martín de los Heros, 12',40.4245,-3.7143,'Argüelles',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','cultura','solo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Renoir%20Plaza%20de%20Espa%C3%B1a%2C%20Madrid',false),
('5a3bb7c3-1c7d-53c3-a8d1-8663a1da7bb1','Cines Princesa','cine','Multicine clásico de Plaza de España, con estrenos y versión original. (ubicación aprox.)','Calle de la Princesa, 3',40.4243,-3.713,'Argüelles',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','cultura','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cines%20Princesa%2C%20Madrid',false),
('d9a4b584-ecef-5d3d-ab1b-f768f2abceeb','Palacio de la Prensa','cine','Cine histórico de 1924 en Callao, con estrenos en salas grandes. (ubicación aprox.)','Plaza del Callao, 4',40.4203,-3.7058,'Centro',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Palacio%20de%20la%20Prensa%2C%20Madrid',false),
('ca85e1b8-f992-5694-a295-6da220b2f00e','Cine Paz','cine','Cine de barrio de toda la vida en Fuencarral, ahora de mk2, con estrenos. (ubicación aprox.)','Calle de Fuencarral, 125',40.431,-3.7028,'Chamberí',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cine%20Paz%2C%20Madrid',false),
('3b973dbe-77ef-59f5-aa0f-3978e2d2997b','Cinesa Proyecciones','cine','Multicine de estrenos en Fuencarral, junto a Quevedo.','Calle de Fuencarral, 136',40.4314,-3.7032,'Chamberí',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cinesa%20Proyecciones%2C%20Madrid',false),
('03b30d1b-b585-5701-a181-ef24363061b3','Yelmo Palafox Luxury','cine','Cine de butacas reclinables en el antiguo Palafox, junto a Bilbao.','Calle de Luchana, 15',40.43,-3.7008,'Chamberí',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','pareja','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Yelmo%20Palafox%20Luxury%2C%20Madrid',false),
('598d8cbb-4729-5a46-aa99-ad08b5496c8f','Verdi Madrid','cine','Cine de versión original junto a Quevedo y Canal. (ubicación aprox.)','Calle de Bravo Murillo, 28',40.4365,-3.7035,'Chamberí',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','cultura','solo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Verdi%20Madrid%2C%20Madrid',false),
('55646c2e-00f6-51bb-a856-2e611d634dbb','Pequeño Cine Estudio','cine','Sala de barrio con ciclos de clásicos y cine de autor. (ubicación aprox.)','Calle de Magallanes, 1',40.4337,-3.7058,'Chamberí',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','cultura','alternativo','solo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Peque%C3%B1o%20Cine%20Estudio%2C%20Madrid',false),
('f6414971-02c5-5c63-a1f2-9fe1445da4ed','Sala Berlanga','cine','Sala de la Fundación SGAE con festivales y cine español. (ubicación aprox.)','Calle de Andrés Mellado, 53',40.4362,-3.715,'Chamberí',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','cultura','alternativo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Sala%20Berlanga%2C%20Madrid',false),
('a991485c-66d0-5723-a127-ba678eaf26e1','Cine Estudio del Círculo de Bellas Artes','cine','Sala del Círculo de Bellas Artes con ciclos de clásicos y cine de autor. (ubicación aprox.)','Calle del Marqués de Casa Riera, 2',40.4185,-3.6967,'Centro',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','cultura','alternativo','solo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cine%20Estudio%20del%20C%C3%ADrculo%20de%20Bellas%20Artes%2C%20Madrid',false),
('65a03677-5d52-53b2-a4aa-c1cf16cf7db7','Sala Iberia (Casa de América)','cine','Sala de cine de la Casa de América, con cine iberoamericano. (ubicación aprox.)','Plaza de Cibeles, 2',40.4197,-3.6928,'Recoletos',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','cultura','alternativo','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Sala%20Iberia%20(Casa%20de%20Am%C3%A9rica)%2C%20Madrid',false),
('11bc62f4-fe31-5d94-a587-03bbf90a770c','Renoir Retiro','cine','Multicine de versión original en el barrio de Retiro.','Calle de Narváez, 42',40.4201,-3.6764,'Retiro',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','cultura','familia','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Renoir%20Retiro%2C%20Madrid',false),
('c4ef29f9-a56c-5812-a088-0b7230dad58a','Cines Embajadores','cine','Multicine de estrenos en versión original y doblada, junto a Embajadores. (ubicación aprox.)','Glorieta de Santa María de la Cabeza, s/n',40.4027,-3.6986,'Arganzuela',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','cultura','familia','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cines%20Embajadores%2C%20Madrid',false),
('56f139ad-2ed0-55a6-a258-f3cd3b59455b','Artistic Metropol','cine','Multicine de estrenos junto a la Tabacalera. (ubicación aprox.)','Calle de las Cigarreras, 6',40.404,-3.704,'Embajadores',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Artistic%20Metropol%2C%20Madrid',false),
('f08bd7b0-25de-578c-a3a1-320cf4b94046','Sala Equis','cine','Antiguo cine reconvertido en bar con proyecciones de cine. (ubicación aprox.)','Calle del Duque de Alba, 4',40.4119,-3.7055,'La Latina',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','alternativo','amigos','pareja','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Sala%20Equis%2C%20Madrid',false),
('59ea0b82-8316-573f-a598-d6d6a4f7662b','Morasol','cine','Cine de barrio en Prosperidad. (ubicación aprox.)','Calle de Pradillo, 4',40.4455,-3.6755,'Chamartín',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','cultura','familia','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Morasol%2C%20Madrid',false),
('57ee0fe4-131b-5440-a6ef-bf7a93df303a','Cinesa Príncipe Pío','cine','Multicine de estrenos en el centro comercial de la estación de Príncipe Pío.','Paseo de la Florida, 2 (Estación de Príncipe Pío)',40.4214,-3.7189,'Moncloa',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cinesa%20Pr%C3%ADncipe%20P%C3%ADo%2C%20Madrid',false),
('fdcdee60-9946-5e36-aa78-479dab1feda4','mk2 Palacio de Hielo','cine','Multicine (antiguos Cines Dreams) en el centro de ocio Palacio de Hielo.','Calle de Silvano, 77',40.463,-3.6365,'Hortaleza',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=mk2%20Palacio%20de%20Hielo%2C%20Madrid',false),
('799a038d-415f-5a49-ae60-1f6d7b44cd11','Yelmo La Vaguada','cine','Multicine de estrenos en el centro comercial La Vaguada. (ubicación aprox.)','Calle de Santiago de Compostela, s/n (C. C. La Vaguada)',40.4795,-3.7095,'Barrio del Pilar',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Yelmo%20La%20Vaguada%2C%20Madrid',false),
('ec5f843f-27e7-5f94-a8aa-fb981f96a385','Cinesa Manoteras','cine','Multicine de estrenos en el centro comercial Manoteras. (ubicación aprox.)','Avenida de Manoteras, 40 (C. C. Manoteras)',40.488,-3.664,'Hortaleza',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cinesa%20Manoteras%2C%20Madrid',false),
('d50f2ef5-b424-511f-a92e-c624eb7dabc4','Cinesa Las Rosas','cine','Multicine de estrenos en el centro comercial Las Rosas. (ubicación aprox.)','Avenida de Guadalajara, 2 (C. C. Las Rosas)',40.428,-3.605,'San Blas',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cinesa%20Las%20Rosas%2C%20Madrid',false),
('de5043cb-61e2-5000-ab14-e836d5a2a089','Cinesa La Gavia','cine','Multicine de estrenos en el centro comercial La Gavia. (ubicación aprox.)','Calle de Adolfo Bioy Casares, 2 (C. C. La Gavia)',40.372,-3.602,'Vallecas',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cinesa%20La%20Gavia%2C%20Madrid',false),
('1f965202-d053-5928-a1e2-be924a58dff1','Cinesa Méndez Álvaro','cine','Multicine de estrenos en el centro comercial Méndez Álvaro. (ubicación aprox.)','Calle del Acanto, 2 (C. C. Méndez Álvaro)',40.3955,-3.678,'Arganzuela',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Cinesa%20M%C3%A9ndez%20%C3%81lvaro%2C%20Madrid',false),
('4e1ade62-2019-5003-aed0-a0943eeec129','Yelmo Plenilunio','cine','Multicine de estrenos en el centro comercial Plenilunio. (ubicación aprox.)','Calle de Aracne, 3 (C. C. Plenilunio)',40.4466,-3.5868,'San Blas',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Yelmo%20Plenilunio%2C%20Madrid',false),
('fe747de8-2e44-58fe-aa15-5a1a302a0ee2','Yelmo Islazul','cine','Multicine de estrenos en el centro comercial Islazul.','Calle de la Calderilla, 1 (C. C. Islazul)',40.3638,-3.7375,'Carabanchel',2,9,120,'{"sat":["12:00","23:30"],"sun":["12:00","23:30"]}'::jsonb,true,array['cine','familia','niños','amigos','lluvia','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Yelmo%20Islazul%2C%20Madrid',false),
('fb8ed07a-3216-5a48-a8d4-08b0e4a4c6a5','Autocine Madrid','cine','Autocine: ves la película desde tu coche, al aire libre. (ubicación aprox.)','Calle de la Isla de Java, 2',40.4879,-3.6807,'Fuencarral',2,9,120,'{"sat":["20:00","23:59"],"sun":["20:00","23:59"]}'::jsonb,false,array['cine','familia','niños','amigos','pareja','alternativo','por-confirmar']::text[],'https://www.openstreetmap.org/search?query=Autocine%20Madrid%2C%20Madrid',false)
on conflict (id) do update set name=excluded.name, category=excluded.category, description=excluded.description, address=excluded.address, lat=excluded.lat, lng=excluded.lng, neighborhood=excluded.neighborhood, price_level=excluded.price_level, avg_cost_eur=excluded.avg_cost_eur, avg_duration_min=excluded.avg_duration_min, opening_hours=excluded.opening_hours, indoor=excluded.indoor, tags=excluded.tags, external_url=excluded.external_url;

