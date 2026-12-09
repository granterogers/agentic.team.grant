-- 1176 - the office clock follows the device it is used on, by default (Grant, 9 December 2026: "Office clock should
-- just be the system time by default").
--
-- An office's zone (public.offices.timezone, 0654) decided "today", when a reminder fires and what a to-do's day is, and
-- nothing could change it: the operator's office was seeded Europe/Athens and every other office UTC. Now the page tells
-- the office the zone its device's clock keeps (Intl, the system time), and the office keeps that zone, unless the
-- office has chosen to hold a zone of its own (timezone_follows_device false; nothing sets that yet, and it is the one
-- place a later "keep my office on Athens time" setting writes).
--
-- app.office_clock_follow(office, zone): the signed-in office only (app.require_office), a zone the database can use
-- (AT TIME ZONE, the test 1099 uses, after a shape check so free text never reaches it unbounded), and only when the
-- office follows its device. For the operator's office the deployment's own zone (system_config grant.timezone, which the
-- morning briefing and the daily series read) moves with it, so the operator has one clock, not two.
-- public.hq_office_clock is the hq-api door (service_role only), in 0742's pattern.

begin;

alter table public.offices
  add column if not exists timezone_follows_device boolean not null default true;

comment on column public.offices.timezone_follows_device is
  '1176: true (the default) means the office keeps the zone of the device it is used on, told by the page; false means '
  'the office holds the zone in timezone as chosen, and the page does not change it.';

create or replace function app.office_clock_follow(p_office uuid, p_zone text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $f$
declare
  v_zone    text := btrim(coalesce(p_zone, ''));
  v_was     text;
  v_follows boolean;
begin
  perform app.require_office(p_office);
  select o.timezone, o.timezone_follows_device into v_was, v_follows
    from public.offices o where o.office_id = p_office;
  if not coalesce(v_follows, false) then
    return jsonb_build_object('zone', v_was, 'changed', false, 'follows', false);
  end if;
  if v_zone = '' or length(v_zone) > 64
     or v_zone !~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2}$' then
    raise exception 'that is not a time zone' using errcode = '22023';
  end if;
  begin
    perform now() at time zone v_zone;
  exception when others then
    raise exception 'that is not a time zone' using errcode = '22023';
  end;
  if v_zone is distinct from v_was then
    update public.offices set timezone = v_zone where office_id = p_office;
    if exists (select 1 from app.operator_offices() op where op = p_office) then
      update public.system_config set value = to_jsonb(v_zone) where key = 'grant.timezone';
    end if;
  end if;
  return jsonb_build_object('zone', v_zone, 'changed', v_zone is distinct from v_was, 'follows', true);
end
$f$;

comment on function app.office_clock_follow(uuid, text) is
  '1176: the office keeps the zone its device''s clock keeps, unless it holds one of its own. Signed-in office only; a '
  'zone the database cannot use is refused (22023).';

revoke all on function app.office_clock_follow(uuid, text) from public, anon, authenticated, service_role;

create or replace function public.hq_office_clock(p_office uuid, p_zone text)
returns jsonb
language sql
security definer
set search_path to ''
as $f$ select app.office_clock_follow(p_office, p_zone) $f$;

revoke all on function public.hq_office_clock(uuid, text) from public, anon, authenticated;
grant execute on function public.hq_office_clock(uuid, text) to service_role;

-- Drive it: a malformed or unknown zone is refused before anything is written, and a null office is refused.
do $c$
declare
  v_office uuid := (select o.office_id from public.offices o where o.state = 'active' order by o.created_at limit 1);
begin
  begin
    perform app.office_clock_follow(null, 'UTC');
    raise exception '1176: a null office was answered';
  exception when sqlstate '42501' then null;
  end;
  if v_office is not null then
    begin
      perform app.office_clock_follow(v_office, 'Not/A_Zone_1176');
      raise exception '1176: an unknown zone was kept';
    exception when sqlstate '22023' then null;
    end;
    begin
      perform app.office_clock_follow(v_office, 'UTC''; drop table x; --');
      raise exception '1176: free text reached the zone';
    exception when sqlstate '22023' then null;
    end;
  end if;
  if exists (select 1 from public.offices where timezone_follows_device is distinct from true) then
    raise exception '1176: an office does not follow its device by default';
  end if;
end
$c$;

commit;
