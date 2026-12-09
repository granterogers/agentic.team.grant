-- 1167 — who an effect reaches is read from where it goes, not only from what it says about itself (#514, ADR-0093)
--
-- app.authorize_effect holds one floor no dial lifts: an effect whose p_audience is 'outside' never proceeds on its own
-- (0611). That audience was only ever DECLARED: by the planner (a model) for a plan step, or by the handler that asked.
-- A delivery labelled 'office' (or nothing) that in fact reached a client was protected only by its capability's level.
--
-- This adds the question the caller asks BEFORE the boundary: given the destination a delivery names, does the office's
-- own record prove it is inside? The caller (src/agents/approval.ts, mayAct) passes the larger of the declared audience
-- and this answer to app.authorize_effect, which is NOT changed and still names no tool (authority proof §11). This
-- function names destination KINDS, never a tool; which tool delivers to which kind is src/agents/destination.ts.
--
-- The rule: inside only when the office's own records prove it. Everything else, including an unknown kind, a malformed
-- destination, an empty recipient list and a null office, is 'outside'.
--
--   email       every address is the office's own: its person's sign-in address, or the account of a connection the
--               office made (integration_connections.account_ref, active or unverified). No domain counts: a domain is
--               shared with strangers (gmail.com), and the office keeps no register of domains it owns.
--   calendar    the office's own calendar ('primary', which is the connected account's own; an address of the office;
--               or, for the operator's office, the deployment's configured calendar.calendar_id), and an attendees list
--               that is given (empty is fine) and holds only the office's own addresses.
--   slack       a channel mapped in a workspace this office installed, with a member list the caller read from Slack
--               (non-empty) of which every member is this office's own Slack person identity or the workspace's bot.
--               The office records no channel membership of its own, so a channel named without members is outside.
--   notebook    a NotebookLM notebook attached, enabled, to a project of this office.
--   notion      a Notion database attached, enabled, to a project of this office (ids compared without dashes).
--   task_board  the Vikunja board the deployment is connected to (system_config), for the operator's office only: the
--               settings are the deployment's, and another office writing there would be writing into somebody else's.
--   attach      attaching a link writes the office's own record of a project and reaches nobody; every later write to
--               what was attached is asked about as a notebook or notion destination.

begin;

create or replace function app.office_address(p_office uuid, p_address text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $f$
  with a as (
    -- "Name <someone@example.com>" or a bare address, lowered and trimmed.
    select lower(btrim(coalesce(substring(coalesce(p_address, '') from '<([^<>]+)>'), p_address, ''))) as addr
  )
  select p_office is not null
     and (select addr from a) ~ '^[^@\s]+@[^@\s]+$'
     and (
       exists (select 1
                 from public.offices o
                 join auth.users u on u.id = o.auth_user_id
                where o.office_id = p_office and o.state = 'active'
                  and lower(btrim(u.email)) = (select addr from a))
       or exists (select 1
                    from public.integration_connections c
                   where c.office_id = p_office
                     and c.state in ('active', 'unverified')
                     and lower(btrim(c.account_ref)) = (select addr from a))
     )
$f$;

comment on function app.office_address(uuid, text) is
  '1167 (#514): whether an address is provably this office''s own: the sign-in address of the office''s person, or the '
  'account of a connection the office made. No domain counts.';

revoke all on function app.office_address(uuid, text) from public, anon, authenticated, service_role;

create or replace function app.destination_audience(p_office uuid, p_destination jsonb)
returns text
language plpgsql
stable
security definer
set search_path to ''
as $f$
declare
  v_kind   text;
  v_inside boolean := false;
  v_list   jsonb;
begin
  if p_office is null or p_destination is null or jsonb_typeof(p_destination) <> 'object'
     or not exists (select 1 from public.offices o where o.office_id = p_office and o.state = 'active') then
    return 'outside';
  end if;
  v_kind := p_destination ->> 'kind';

  if v_kind = 'email' then
    v_list := p_destination -> 'addresses';
    v_inside := jsonb_typeof(v_list) = 'array' and jsonb_array_length(v_list) > 0
      and not exists (select 1 from jsonb_array_elements(v_list) e
                       where jsonb_typeof(e) <> 'string' or not app.office_address(p_office, e #>> '{}'));

  elsif v_kind = 'calendar' then
    v_list := p_destination -> 'attendees';
    v_inside := coalesce(btrim(p_destination ->> 'calendar'), '') <> ''
      and (   p_destination ->> 'calendar' = 'primary'
           or app.office_address(p_office, p_destination ->> 'calendar')
           or (    exists (select 1 from app.operator_offices() op where op = p_office)
               and p_destination ->> 'calendar' = (select c.value #>> '{}' from public.system_config c
                                                    where c.key = 'calendar.calendar_id')))
      and jsonb_typeof(v_list) = 'array'
      and not exists (select 1 from jsonb_array_elements(v_list) e
                       where jsonb_typeof(e) <> 'string' or not app.office_address(p_office, e #>> '{}'));

  elsif v_kind = 'slack' then
    v_list := p_destination -> 'members';
    v_inside := jsonb_typeof(v_list) = 'array' and jsonb_array_length(v_list) > 0
      and exists (
        select 1
          from public.slack_channel_map m
          join public.slack_workspaces w on w.team_id = m.team_id
         where m.channel_id = p_destination ->> 'channel'
           and m.active and w.installed and w.office_id = p_office
           and not exists (
             select 1 from jsonb_array_elements(v_list) e
              where jsonb_typeof(e) <> 'string'
                 or not (   e #>> '{}' = w.bot_user_id
                         or exists (select 1 from public.subject_identities s
                                     where s.office_id = p_office and s.origin_channel = 'slack'
                                       and s.kind = 'person' and s.actor = e #>> '{}'))));

  elsif v_kind in ('notebook', 'notion') then
    v_inside := coalesce(btrim(p_destination ->> (case when v_kind = 'notebook' then 'notebook' else 'database' end)), '') <> ''
      and exists (
        select 1
          from public.project_attachments a
          join public.projects p on p.project_id = a.project_id
         where p.office_id = p_office
           and a.enabled
           and a.connector = case when v_kind = 'notebook' then 'notebooklm' else 'notion' end
           and (   (v_kind = 'notebook' and a.external_ref = btrim(p_destination ->> 'notebook'))
                or (v_kind = 'notion'
                    and lower(replace(a.external_ref, '-', '')) = lower(replace(btrim(p_destination ->> 'database'), '-', '')))));

  elsif v_kind = 'task_board' then
    v_inside := exists (select 1 from app.operator_offices() op where op = p_office)
      and coalesce(btrim(p_destination ->> 'board'), '') <> ''
      and p_destination ->> 'board' = (
        select 'vikunja:' || (b.value #>> '{}') || '#' || coalesce((pid.value #>> '{}'), '0')
          from public.system_config b
          left join public.system_config pid on pid.key = 'vikunja.project_id'
         where b.key = 'vikunja.base_url');

  elsif v_kind = 'attach' then
    -- Attaching writes a row of the office's own and nothing to the destination (see the header).
    v_inside := coalesce(btrim(p_destination ->> 'connector'), '') <> ''
            and coalesce(btrim(p_destination ->> 'ref'), '') <> '';
  end if;

  return case when coalesce(v_inside, false) then 'office' else 'outside' end;
end
$f$;

comment on function app.destination_audience(uuid, jsonb) is
  '1167 (#514, ADR-0093): office when this office''s own records prove the destination is inside, else outside. Names '
  'destination kinds (email, calendar, slack, notebook, notion, task_board, attach), never a tool. Asked by the caller '
  'of app.authorize_effect, which is given the larger of the declared and the derived audience.';

revoke all on function app.destination_audience(uuid, jsonb) from public, anon, authenticated, service_role;

-- Drive it: the unknown and the malformed are outside; an address that is not the office's is outside; the boundary is
-- untouched and still names no tool; and this function names no tool either.
do $c$
declare
  v_office uuid := (select o.office_id from public.offices o where o.state = 'active' order by o.created_at limit 1);
begin
  if app.destination_audience(null, '{"kind":"email","addresses":["a@b.c"]}'::jsonb) <> 'outside' then
    raise exception '1167: a destination with no office is not outside';
  end if;
  if v_office is not null then
    if app.destination_audience(v_office, null) <> 'outside'
       or app.destination_audience(v_office, '{"kind":"carrier-pigeon"}'::jsonb) <> 'outside'
       or app.destination_audience(v_office, '"a string"'::jsonb) <> 'outside'
       or app.destination_audience(v_office, '{"kind":"email","addresses":[]}'::jsonb) <> 'outside'
       or app.destination_audience(v_office, '{"kind":"email","addresses":["nobody-1167@example.invalid"]}'::jsonb) <> 'outside'
       or app.destination_audience(v_office, '{"kind":"calendar","calendar":"primary"}'::jsonb) <> 'outside'
       or app.destination_audience(v_office, '{"kind":"slack","channel":"C1167XXXXX"}'::jsonb) <> 'outside'
       or app.destination_audience(v_office, '{"kind":"notebook","notebook":"no-such-notebook-1167"}'::jsonb) <> 'outside' then
      raise exception '1167: an unknown, malformed or unprovable destination is not outside';
    end if;
    if app.destination_audience(v_office, '{"kind":"calendar","calendar":"primary","attendees":[]}'::jsonb) <> 'office'
       or app.destination_audience(v_office, '{"kind":"attach","connector":"notion","ref":"x"}'::jsonb) <> 'office' then
      raise exception '1167: the office''s own calendar, or an attach, is not inside';
    end if;
  end if;
  if pg_get_functiondef('app.authorize_effect(uuid, uuid, text, uuid, text, text, text, uuid, text, text)'::regprocedure)
     ~ '(slack|gmail|notion|notebook|calendar|task\.board)\.' then
    raise exception '1167: app.authorize_effect names a tool';
  end if;
  if pg_get_functiondef('app.destination_audience(uuid, jsonb)'::regprocedure)
     ~ '(slack|gmail|notion|notebook|calendar|task\.board)\.(post|write|send|draft)' then
    raise exception '1167: app.destination_audience names a tool';
  end if;
end
$c$;

commit;
