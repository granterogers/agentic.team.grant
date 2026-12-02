import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/*
  QA round of 2 December 2026, speed. Read on production: a message typed in Team HQ waited 2 to 170 seconds (about 15 typical)
  between arriving and the worker starting it, because the turn route queued the job and started nothing; the once-a-minute
  heartbeat picked it up. Telegram and Slack kick the worker themselves. The turn now does too, pinned to the database's region.
*/
const src = readFileSync(
  new URL('../../supabase/functions/voice/index.ts', import.meta.url),
  'utf8',
)
const deploy = readFileSync(new URL('../../scripts/deploy/voice.ts', import.meta.url), 'utf8')

describe('the Team HQ turn starts the work it queued', () => {
  it('kicks the worker only after the job exists, and says whether it did', () => {
    const enqueue = src.indexOf("rpc('enqueue_inbound'")
    const refused = src.indexOf("did: 'refused'", enqueue)
    const kick = src.indexOf('const kicked = kickWorker()')
    expect(enqueue).toBeGreaterThan(0)
    expect(kick).toBeGreaterThan(refused)
    expect(src).toMatch(
      /did: 'delegated',\s*job_id: queued\.job_id,\s*command_id: commandId,\s*kicked,/,
    )
  })
  it('presents the kick secret, pins the region when one is set, and keeps the runtime alive for the request', () => {
    const fn = src.slice(
      src.indexOf('const kickWorker = '),
      src.indexOf('return true', src.indexOf('const kickWorker = ')),
    )
    expect(fn).toContain('Authorization: `Bearer ${WORKER_KICK_SECRET}`')
    expect(fn).toContain("'x-region': WORKER_REGION")
    expect(fn).toContain('waitUntil')
    expect(fn).toContain('.catch(() => undefined)')
  })
  it('control: with no worker URL or secret it kicks nothing (the heartbeat still drains the queue)', () => {
    expect(src).toContain("if (WORKER_URL === '' || WORKER_KICK_SECRET === '') return false")
  })
  it('the deploy sets the worker URL, the kick secret and the region it read from the platform', () => {
    for (const name of ['WORKER_URL', 'WORKER_KICK_SECRET', 'WORKER_REGION'])
      expect(deploy).toContain(`name: '${name}'`)
    expect(deploy).toContain("name = 'worker.kick_secret'")
    expect(deploy).toMatch(/\.region \?\? ''/)
  })
})
