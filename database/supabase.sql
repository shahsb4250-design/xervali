-- Run once in the Supabase SQL Editor for a NEW dedicated XERVALI project.
-- Never drop or reset this table on redeploy: it contains all live store data.
create table if not exists public.xervali_state (
  id integer primary key check (id = 1),
  revision bigint not null check (revision >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object')
);
alter table public.xervali_state enable row level security;
revoke all on table public.xervali_state from public, anon, authenticated;
grant select, insert, update on table public.xervali_state to service_role;

create table if not exists public.xervali_rate_limits (
  key text primary key,
  hits integer not null check (hits > 0),
  expires_at timestamptz not null
);
create index if not exists xervali_rate_expiry on public.xervali_rate_limits(expires_at);
alter table public.xervali_rate_limits enable row level security;
revoke all on table public.xervali_rate_limits from public, anon, authenticated;
grant select, insert, update, delete on table public.xervali_rate_limits to service_role;

create or replace function public.xervali_rate_limit(p_key text, p_max integer, p_window_ms integer)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  current_hits integer;
  instant timestamptz := clock_timestamp();
begin
  if length(p_key) <> 64 or p_max < 1 or p_max > 10000 or p_window_ms < 1000 or p_window_ms > 86400000 then
    raise exception 'invalid rate-limit parameters';
  end if;
  insert into public.xervali_rate_limits as r (key, hits, expires_at)
    values (p_key, 1, instant + (p_window_ms * interval '1 millisecond'))
  on conflict (key) do update set
    hits = case when r.expires_at <= instant then 1 else least(r.hits + 1, p_max + 1) end,
    expires_at = case when r.expires_at <= instant then instant + (p_window_ms * interval '1 millisecond') else r.expires_at end
  returning hits into current_hits;
  if random() < 0.01 then
    delete from public.xervali_rate_limits where expires_at < instant;
  end if;
  return current_hits;
end;
$$;
revoke all on function public.xervali_rate_limit(text,integer,integer) from public, anon, authenticated;
grant execute on function public.xervali_rate_limit(text,integer,integer) to service_role;
