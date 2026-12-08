/*
  "FORGET THAT" AFTER A PREFERENCE FORGETS THE PREFERENCE (QA 7 December 2026, F45).

  "I prefer morning meetings." then "Forget that." was answered by the stop reader: "Nothing was still running - 4 had
  already finished...". B11-67 (preference.ts) had already taught the office to read a bare "forget that" as withdrawing
  a preference, but only when its own previous reply was the say-back of a STORED one. An unmarked preference is OFFERED
  (#290), not stored, and an unanswered one has no say-back at all, so both fell through to the stop reader, which ran
  app.stop_conversation_work on whatever the conversation had in flight.

  So "that" is read from the office's own record, in this order: the previous reply named a stored rule, or named an
  offered one, or the person's own previous message stated a preference. Anything else is not this reader's: a bare
  "forget it" after a request is still a call-off.
*/

import type { SqlExecutor } from '../db/executor.ts'
import { forgetsBareThat } from './preference.ts'

export interface WhatThatWas {
  /** The words to forget: the rule the office named, or the person's own sentence. */
  readonly rule: string
  readonly how: 'stored' | 'offered' | 'said'
}

const STORED = [
  /Noted as a standing preference[^:“]*:\s*“([^”]{4,280})”/,
  /Already had that one[^“]*“([^”]{4,280})”/,
]
const OFFERED = /could make that a standing rule:\s*"([^"\n]{4,400})"/

/*
  A sentence that states a preference, in the first person or as a lasting instruction. Short on purpose: this is only
  asked of the message right before a bare "forget that", so a miss costs one more sentence from the person.
*/
const STATES_A_PREFERENCE =
  /^\s*(?:(?:i|we)\s+(?:(?:really|much|also|do|would|usually|generally)\s+)?(?:prefer|like|love|hate|dislike|want|'?d\s+rather|would\s+rather|always|never)\b|(?:always|never|from\s+now\s+on|please\s+always|please\s+never)\b|my\s+preference\b)/i

export function whatThatWas(
  forgetting: string,
  previousSaid: string | null,
  previousAnswer: string | null,
): WhatThatWas | null {
  if (!forgetsBareThat(forgetting)) return null
  const answer = previousAnswer ?? ''
  for (const re of STORED) {
    const m = re.exec(answer)
    if (m?.[1] !== undefined) return { rule: m[1].trim(), how: 'stored' }
  }
  const offered = OFFERED.exec(answer)
  if (offered?.[1] !== undefined) return { rule: offered[1].trim(), how: 'offered' }
  const said = String(previousSaid ?? '').trim()
  if (said !== '' && said.length <= 280 && STATES_A_PREFERENCE.test(said))
    return { rule: said, how: 'said' }
  return null
}

/** "I prefer morning meetings." -> "you prefer morning meetings"; anything else is quoted. */
export function restated(rule: string): string {
  const plain = rule.replace(/[.!\s]+$/, '').trim()
  const own = /^(?:i|we)\s+(.+)$/i.exec(plain)
  if (own?.[1] !== undefined) return `you ${own[1].replace(/\bmy\b/gi, 'your')}`
  return `“${plain}”`
}

export function forgottenReply(
  rule: string,
  done: { declined: number; retracted: number; error?: string | null },
): string {
  if (typeof done.error === 'string' && done.error !== '') {
    return `I could not forget that: ${done.error}. Nothing was changed.`
  }
  const head = `Forgotten: ${restated(rule)}.`
  if (done.retracted > 0)
    return `${head} It is no longer a standing preference, and nothing has replaced it.`
  if (done.declined > 0) {
    return `${head} I declined the offer to keep it as a standing rule, so it is not kept anywhere.`
  }
  return `${head} It was not kept anywhere, so there was nothing to remove, and nothing else was stopped or changed.`
}

const lit = (s: string): string => `'${s.replace(/'/g, "''")}'`

/**
 * Withdraw it: decline any open offer of it and retract any rule in force that holds it, both through the office's own
 * doors (app.decide_suggestion, app.retract_lesson) and in the name of whoever is speaking.
 */
export async function forgetIt(
  db: SqlExecutor,
  jobId: string,
  by: string,
  projectId: string | null,
  rule: string,
): Promise<string> {
  const slug = `regexp_replace(lower(${lit(rule.slice(0, 280))}), '[^a-z0-9]+', '-', 'g')`
  const key = `btrim(${slug}, '-')`
  let declined = 0
  let retracted = 0
  let error: string | null = null
  try {
    const offers = await db.execute(`
      select s.suggestion_id::text as id
        from public.suggestions s
       where s.office_id = app.job_office(${lit(jobId)}::uuid)
         and s.kind = 'standing_rule' and s.state = 'open'
         and s.raised_at > app.now_utc() - interval '1 day'
         and length(${key}) >= 6
         and position(${key} in s.subject_ref) > 0
       order by s.raised_at desc limit 3`)
    for (const row of offers.rows as { id: string }[]) {
      const r = await db.execute(
        `select app.decide_suggestion(app.job_office(${lit(jobId)}::uuid), ${lit(row.id)}::uuid, false, ${lit(by)}) as r`,
      )
      const got = (r.rows[0] as { r?: { error?: string } } | undefined)?.r
      if (typeof got?.error === 'string') error = got.error
      else declined += 1
    }
    const lessons = await db.execute(`
      with mine as (select app.harness_author(${lit(by)}) as harness)
      select f.lesson_id::text as id
        from mine,
             app.lessons_for(app.job_office(${lit(jobId)}::uuid),
                             ${projectId === null ? 'null' : `${lit(projectId)}::uuid`}, null, null, 200, mine.harness) f
       where length(${key}) >= 6
         and position(${key} in btrim(regexp_replace(lower(f.body), '[^a-z0-9]+', '-', 'g'), '-')) > 0
       limit 3`)
    for (const row of lessons.rows as { id: string }[]) {
      const r = await db.execute(`
        select app.retract_lesson(
          p_office => app.job_office(${lit(jobId)}::uuid),
          p_lesson_id => ${lit(row.id)}::uuid,
          p_why => ${lit(`Withdrawn: forget that (${rule.slice(0, 160)})`)},
          p_by => ${lit(by)}) as r`)
      const got = (r.rows[0] as { r?: { error?: string } } | undefined)?.r
      if (typeof got?.error === 'string') error = got.error
      else retracted += 1
    }
  } catch (e) {
    error = String((e as Error)?.message ?? e).slice(0, 160)
  }
  return forgottenReply(rule, {
    declined,
    retracted,
    error: declined + retracted > 0 ? null : error,
  })
}
