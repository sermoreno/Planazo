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
