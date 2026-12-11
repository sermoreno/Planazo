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
