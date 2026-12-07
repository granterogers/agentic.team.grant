import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { describeSecrets, setFunctionSecrets } from '../../scripts/deploy/lib/function-secrets.ts'

/* #370 items 5 and 10: a deploy writes a project-wide function secret only when its value differs. */

const digest = (v: string): string => createHash('sha256').update(v).digest('hex')
const API = 'https://api.example.test/v1/projects/ref'

const fakePlatform = (listing: unknown, listOk = true) => {
  const posts: { name: string; value: string }[][] = []
  const fetchFn = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)) as { name: string; value: string }[])
      return new Response('', { status: 201 })
    }
    if (!listOk) return new Response('no', { status: 500 })
    return new Response(JSON.stringify(listing), { status: 200 })
  }) as typeof fetch
  return { posts, fetchFn }
}

describe('setFunctionSecrets (#370 items 5, 10)', () => {
  it('writes nothing when every value already matches the listed digest', async () => {
    const p = fakePlatform([
      { name: 'HQ_API_TOKEN', value: digest('tok') },
      { name: 'SIGNIN_ALLOWED_ORIGIN', value: digest('https://a,https://b').toUpperCase() },
    ])
    const out = await setFunctionSecrets(
      API,
      'mgmt',
      [
        { name: 'HQ_API_TOKEN', value: 'tok' },
        { name: 'SIGNIN_ALLOWED_ORIGIN', value: 'https://a,https://b' },
      ],
      p.fetchFn,
    )
    expect(p.posts).toEqual([])
    expect(out.written).toEqual([])
    expect(out.unchanged).toEqual(['HQ_API_TOKEN', 'SIGNIN_ALLOWED_ORIGIN'])
    expect(out.ok).toBe(true)
  })

  it('writes only the one that differs, and names it', async () => {
    const p = fakePlatform([
      { name: 'HQ_API_TOKEN', value: digest('tok') },
      { name: 'SIGNIN_ALLOWED_ORIGIN', value: digest('https://a') },
    ])
    const out = await setFunctionSecrets(
      API,
      'mgmt',
      [
        { name: 'HQ_API_TOKEN', value: 'tok' },
        { name: 'SIGNIN_ALLOWED_ORIGIN', value: 'https://a,https://b' },
        { name: 'PASSWORD_SIGN_IN', value: '0' },
      ],
      p.fetchFn,
    )
    expect(p.posts).toEqual([
      [
        { name: 'SIGNIN_ALLOWED_ORIGIN', value: 'https://a,https://b' },
        { name: 'PASSWORD_SIGN_IN', value: '0' },
      ],
    ])
    expect(out.written).toEqual(['SIGNIN_ALLOWED_ORIGIN', 'PASSWORD_SIGN_IN'])
    expect(describeSecrets(out)).toContain(
      'wrote SIGNIN_ALLOWED_ORIGIN, PASSWORD_SIGN_IN (http 201)',
    )
    expect(describeSecrets(out)).toContain('unchanged, not written: HQ_API_TOKEN')
  })

  it('writes everything, as before, when the listing cannot be read', async () => {
    const p = fakePlatform(null, false)
    const out = await setFunctionSecrets(
      API,
      'mgmt',
      [{ name: 'HQ_API_TOKEN', value: 'tok' }],
      p.fetchFn,
    )
    expect(p.posts).toEqual([[{ name: 'HQ_API_TOKEN', value: 'tok' }]])
    expect(out.written).toEqual(['HQ_API_TOKEN'])
  })

  it('writes everything when the listing is in a shape it does not know (no false match)', async () => {
    const p = fakePlatform({ secrets: [{ name: 'HQ_API_TOKEN', value: digest('tok') }] })
    const out = await setFunctionSecrets(
      API,
      'mgmt',
      [{ name: 'HQ_API_TOKEN', value: 'tok' }],
      p.fetchFn,
    )
    expect(out.written).toEqual(['HQ_API_TOKEN'])
  })

  it('never puts a value or a digest in the log line', async () => {
    const p = fakePlatform([])
    const out = await setFunctionSecrets(
      API,
      'mgmt',
      [{ name: 'HQ_API_TOKEN', value: 'tok-secret' }],
      p.fetchFn,
    )
    const line = describeSecrets(out)
    expect(line).not.toContain('tok-secret')
    expect(line).not.toContain(digest('tok-secret'))
  })
})
