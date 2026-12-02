/**
 * B4-28, the office's half (migration 1130). The database absorbs an identical post that arrives while the first is still
 * going out; the voice route must then answer with the first command instead of "could not record what you said". The
 * behaviour itself is proven on a replica (scripts/isolated/ux-be/09-echo-is-one-command.sql, 09-echo-concurrent.ts); this
 * pins the route's half of the contract.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync('supabase/functions/voice/index.ts', 'utf8')
const migration = readFileSync(
  'migrations/1130_the_same_words_sent_again_while_the_first_is_going_out_are_one_command.sql',
  'utf8',
)

describe('B4-28: the same words sent again while the first is going out are one command', () => {
  const echo = src.slice(
    src.indexOf("rpc('echoed_command'"),
    src.indexOf("rpc('echoed_command'") + 400,
  )

  it('the route asks for the echoed command only after its own key found nothing, and before giving up', () => {
    const ask = src.indexOf("rpc('echoed_command'")
    expect(ask).toBeGreaterThan(src.indexOf('A replay of a message the page named'))
    expect(ask).toBeLessThan(
      src.indexOf(
        "if (commandId === undefined) return json({ error: 'could not record what you said' }, 503)",
      ),
    )
  })

  it('with the verified office, speaker, channel, the project it filed under, and the words', () => {
    for (const arg of [
      'p_office: office',
      'p_actor: speaker.actor',
      'p_channel: originChannel',
      'p_project: stated',
      'p_instruction: said',
    ]) {
      expect(echo).toContain(arg)
    }
  })

  it('the database covers only the two dashboard channels, within three seconds, before the first is acknowledged', () => {
    expect(migration).toContain("new.origin_channel not in ('teamhq', 'voice')")
    expect(migration).toContain("interval '3 seconds'")
    expect(migration).toContain('and c.job_id is null')
    expect(migration).toContain('and c.processed_at is null')
    expect(migration).toContain('pg_advisory_xact_lock')
  })

  it('only a plain message is absorbed, and the trigger fires after every other BEFORE check', () => {
    for (const col of [
      'job_id',
      'paired_with',
      'callback_action',
      'compensates_event_id',
      'voice_file_id',
    ]) {
      expect(migration).toContain(`new.${col} is not null`)
    }
    expect(migration).toContain('create trigger z9_an_echo_is_the_command_it_echoes')
  })

  it('the lookup is the service role’s only', () => {
    expect(migration).toMatch(
      /revoke all on function public\.echoed_command\([^)]*\) from public, anon, authenticated/,
    )
    expect(migration).toMatch(
      /grant execute on function public\.echoed_command\([^)]*\) to service_role/,
    )
  })
})
