-- 1143 (#510, ADR-0084): a weekly copy of the newest verified backup leaves the project, sealed, for the owner's Drive.
--
-- Three things, none of which sends anything anywhere by itself:
--
--   1. Drive's consent asks for `drive.file` beside `drive.readonly`. `drive.file` lets Team HQ see, change and delete
--      ONLY the files it made itself; it is how the backup folder is written and pruned without any reach into the
--      owner's other files. It takes effect at the owner's next "Reconnect Google"; until then the handler says so.
--   2. A sealing passphrase is made in the vault, here, by the database: 24 random bytes, never printed, never in the
--      repository. The weekly vault export carries it with every other credential, so a restore from Drive does not
--      need this project. Made only if absent, so applying this twice never changes a passphrase old copies need.
--   3. A weekly responsibility, `weekly-offsite-backup`, runs `office.offsite_backup` (src/handlers/offsite-backup.ts).
--      Enabled: without the permission it records one sentence saying what is missing and how to give it, which is the
--      honest state of the copy, and the first run after the reconnect makes the copy.

begin;

update public.google_services
   set scopes = 'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file'
 where slug = 'drive'
   and position('drive.file' in scopes) = 0;

do $passphrase$
begin
  if not exists (select 1 from vault.secrets where name = 'backup.offsite_passphrase') then
    perform vault.create_secret(
      translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/=', '-_'),
      'backup.offsite_passphrase',
      'Seals the weekly off-project backup in the owner''s Google Drive (#510). openssl enc -d -aes-256-cbc -pbkdf2 '
      '-iter 600000 -md sha256 opens it. Travels with the vault export.');
  end if;
end
$passphrase$;

-- Beside the nightly backup it copies: the same office, the same specialist.
insert into public.responsibilities
  (office_id, slug, staff_id, description, job_kind, period_minutes, enabled)
select n.office_id, 'weekly-offsite-backup', n.staff_id,
       'Once a week, seal the newest verified backup and keep it in a folder Team HQ made in the owner''s Google '
       'Drive, so losing this project does not lose every copy (#510).',
       'office.offsite_backup', 10080, true
  from public.responsibilities n where n.slug = 'nightly-backup'
on conflict (office_id, slug) do update
  set job_kind = excluded.job_kind,
      period_minutes = excluded.period_minutes,
      description = excluded.description;

do $check$
declare
  v_all text := app.google_scopes_in_use();
begin
  if position('drive.file' in v_all) = 0 then
    raise exception '1143: drive.file is not in the consent the Connect Google button asks for: %', v_all;
  end if;
  if position('drive.readonly' in v_all) = 0 then
    raise exception '1143: drive.readonly fell out of the consent: %', v_all;
  end if;
  if (select length(decrypted_secret) from vault.decrypted_secrets where name = 'backup.offsite_passphrase') < 24 then
    raise exception '1143: the sealing passphrase is missing or short';
  end if;
  if not exists (select 1 from public.responsibilities
                  where slug = 'weekly-offsite-backup' and job_kind = 'office.offsite_backup'
                    and period_minutes = 10080) then
    raise exception '1143: the weekly responsibility is not registered';
  end if;
end
$check$;

commit;
