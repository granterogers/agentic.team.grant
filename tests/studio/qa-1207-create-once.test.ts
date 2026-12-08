import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * F22, F27 (QA handoff, 7 December 2026): a press of "Create project" after a 502 made a second project, and ten
 * arrived with one name. One typed name now carries one request id, a transport failure is retried once with the SAME
 * id, a refusal is not retried, and the form ignores a press while one is out. The database half (a repeat of an id
 * returns the first project) is proven by scripts/isolated/ux-be/12-create-once.sql.
 */

type Act = (action: string, args: Record<string, unknown>) => Promise<unknown>
type Mod = {
  createProjectOnce: (
    act: Act,
    o: { name: string; request: string; force?: boolean },
    wait?: number,
  ) => Promise<unknown>
  didNotAnswer: (e: unknown) => boolean
  newRequestId: () => string
}
const WHERE = '../../web/studio/bc/create-once.js'
const load = async (): Promise<Mod> => (await import(WHERE)) as Mod

const status = (n: number) => Object.assign(new Error(`The server returned ${n}`), { status: n })
const unreachable = () =>
  Object.assign(new Error('Your office did not answer in 30 seconds.'), { name: 'Unreachable' })

describe('F27 a project is asked for once per typed name', () => {
  it('F27_retries_a_502_once_with_the_same_request_id', async () => {
    const { createProjectOnce } = await load()
    const seen: Record<string, unknown>[] = []
    const act: Act = async (_a, args) => {
      seen.push(args)
      if (seen.length === 1) throw status(502)
      return { slug: 'kitchen', repeat: true }
    }
    const made = await createProjectOnce(act, { name: 'Kitchen', request: 'req-1' }, 0)
    expect(made).toEqual({ slug: 'kitchen', repeat: true })
    expect(seen).toHaveLength(2)
    expect(seen.map((a) => a.p_request)).toEqual(['req-1', 'req-1'])
    expect(seen[0]).not.toHaveProperty('p_force')
  })

  it('F27_does_not_retry_a_refusal', async () => {
    const { createProjectOnce } = await load()
    let calls = 0
    const act: Act = async () => {
      calls += 1
      throw new Error('A project needs a name.')
    }
    await expect(createProjectOnce(act, { name: 'X', request: 'r' }, 0)).rejects.toThrow(
      'A project needs a name.',
    )
    expect(calls).toBe(1)
  })

  it('F22_two_silences_name_the_project_and_promise_no_second_one', async () => {
    const { createProjectOnce } = await load()
    let calls = 0
    const act: Act = async () => {
      calls += 1
      throw unreachable()
    }
    await expect(createProjectOnce(act, { name: 'Garden shed', request: 'r' }, 0)).rejects.toThrow(
      /"Garden shed" may not have been made yet.*will not make a second one/,
    )
    expect(calls).toBe(2)
  })

  it('F27_force_is_sent_only_when_asked', async () => {
    const { createProjectOnce } = await load()
    const seen: Record<string, unknown>[] = []
    const act: Act = async (_a, args) => {
      seen.push(args)
      return { slug: 's' }
    }
    await createProjectOnce(act, { name: 'A', request: 'r', force: true }, 0)
    expect(seen[0]?.p_force).toBe(true)
  })

  it('F27_tells_silence_from_refusal', async () => {
    const { didNotAnswer, newRequestId } = await load()
    expect(didNotAnswer(status(502))).toBe(true)
    expect(didNotAnswer(status(504))).toBe(true)
    expect(didNotAnswer(unreachable())).toBe(true)
    expect(didNotAnswer(status(400))).toBe(false)
    expect(didNotAnswer(new Error('refused'))).toBe(false)
    expect(newRequestId()).not.toBe(newRequestId())
  })

  it('F27_the_form_sends_the_id_ignores_a_press_in_flight_and_drops_the_force_after_a_failure', () => {
    const src = readFileSync('web/studio/bc/account.js', 'utf8')
    const form = src.slice(src.indexOf('function wireProject'))
    expect(form).toMatch(/if \(inflight\) return/)
    expect(form).toMatch(/createProjectOnce\(act, \{ name, request, force: confirmed === name \}\)/)
    expect(form).toMatch(/if \(made === null\) \{\s*\/\/[^\n]*\n\s*confirmed = ''/)
    // Control: the old form forced on every press after one "Create it anyway" and would fail this.
    const old = '...(confirmed === name ? { p_force: true } : {}),\n          }),'
    expect(old).not.toMatch(/if \(inflight\) return/)
    // The status reaches the caller, or a 502 reads as a refusal and is never retried.
    expect(readFileSync('web/studio/office.js', 'utf8')).toMatch(/failed\.status = r\.status/)
  })
})
