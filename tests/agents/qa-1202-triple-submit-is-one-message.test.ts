import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/*
  QA round of 2 December 2026, B4-28: "Add a to-do: call the caterers by Friday, assigned to Emma." was filed three times
  in 0.7 s from one visit (read on production: three inbound_commands, 14:48:44.173 / .301 / .885, each with its own
  message id), and the office answered three times. The turn route now answers an identical message from the same person
  in the same project within three seconds with the command it already made.
*/
describe('the same words twice in three seconds are one message', () => {
  const src = readFileSync(
    new URL('../../supabase/functions/voice/index.ts', import.meta.url),
    'utf8',
  )
  const guard = src.slice(
    src.indexOf('const echoOf = async'),
    src.indexOf('const echo = await echoOf()'),
  )

  it('looks for the same office, person, channel, words and project in the last three seconds', () => {
    expect(guard).toContain('new Date(Date.now() - 3_000)')
    for (const f of [
      'office_id=eq.',
      'actor=eq.',
      'origin_channel=eq.',
      'instruction=eq.',
      'received_at=gte.',
    ])
      expect(guard).toContain(f)
    expect(guard).toContain("'&project_id=is.null'")
  })

  it('files nothing new when it finds one, and answers with that command', () => {
    expect(src).toMatch(
      /echo !== undefined\s*\?\s*new Response\('\[\]', \{ status: 409 \}\)\s*:\s*await store\(row\(stated, addressedTo\)\)/,
    )
    expect(src).toContain('let commandId = rows[0]?.command_id ?? echo')
  })

  it('control: a lookup that fails files the message as before', () => {
    expect(guard).toContain('if (found === null || !found.ok) return undefined')
  })
})
