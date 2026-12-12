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
