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
