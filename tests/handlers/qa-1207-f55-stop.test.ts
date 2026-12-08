import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/*
  QA 7 December 2026, F55: "Stop." sent 12 s after a request queued behind it and was answered 40 s later; there was no
  Stop button. The database half (app.stop_if_asked, turn_status 'stopped') is proved on a replica by
  scripts/isolated/ux-be/15-stop-is-a-stop.sql; this holds the doors to it.
*/
const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')

describe('F55: a stop is a stop', () => {
  it('the voice door (Team HQ chat and speech) asks the canonical layer about a stop before anything is queued', () => {
    const voice = read('supabase/functions/voice/index.ts')
    const stop = voice.indexOf("rpc('stop_if_asked'")
    expect(stop).toBeGreaterThan(0)
    expect(stop).toBeLessThan(voice.indexOf("rpc('voice_answer'"))
    expect(stop).toBeLessThan(voice.indexOf("rpc('enqueue_inbound'"))
  })

  it('the migration offers it to the door and to nobody else', () => {
    const m = read('migrations/1154_stop_is_a_stop.sql')
    expect(m).toMatch(
      /grant execute on function public\.stop_if_asked\(uuid, uuid\) to service_role/,
    )
    expect(m).toMatch(
      /revoke all on function app\.stop_if_asked\(uuid, uuid\) from public, anon, authenticated, service_role/,
    )
  })

  it('the chat says "Stopped" where the turn was waiting, and the waiting line has a Stop button', () => {
    const chat = read('web/studio/chat.js')
    expect(chat).toMatch(/st\.state === 'stopped'/)
    expect(chat).toContain('Stopped, as you asked. Nothing more will be done on this request.')
    const app = read('web/studio/app.js')
    expect(app).toMatch(/data-chat-stop="\$\{esc\(m\.job\)\}"/)
    expect(app).toMatch(/querySelectorAll\('\[data-chat-stop\]'\)/)
  })
})
