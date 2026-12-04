-- The Google home office is only ever the named operator (#423).
--
-- app.google_home_office() answered coalesce(app.operator_office(), app.sole_person_office()): with no operator named,
-- the deployment's one person office, if there was exactly one. That fallback is a guess from a count. It fails closed
-- with two people, but it would hand the bare Google credential to whoever happened to be the only person office the
-- moment an operator row went missing. The office that holds the deployment's bare Google credential is now the named
-- operator and nobody else: with no operator, there is no home office, and the bare credential is served to no one.
--
-- The worker's mail and calendar readers lost their own "the only office" fallback in the same change (officeId is
-- required), so neither layer guesses any more. Proof: scripts/isolated/google-office-binding.ts.

create or replace function app.google_home_office()
 returns uuid
 language sql
 stable security definer
 set search_path to ''
as $function$
  -- The office that holds the deployment's bare Google credential: the named operator's, and never guessed (#423).
  select app.operator_office()
$function$;
