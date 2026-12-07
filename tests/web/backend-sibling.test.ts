import { describe, expect, it } from 'vitest'

// #370 item 1: a gateway slug with a digit or a hyphen in its suffix resolved every sibling to the GATEWAY.
const WHERE = '../../web/studio/backend.js'
const { siblingOf } = (await import(WHERE)) as { siblingOf: (api: string, name: string) => string }
const BASE = 'https://ref.example.test/functions/v1'

describe('R370 siblings are derived from the gateway for any slug', () => {
  it('the plain gateway', () => {
    expect(siblingOf(`${BASE}/hq-api`, 'signin')).toBe(`${BASE}/signin`)
  })
  it('a letters suffix, as before', () => {
    expect(siblingOf(`${BASE}/hq-api-basecamp`, 'voice-token')).toBe(`${BASE}/voice-token`)
  })
  it('a suffix with a digit, and one with a hyphen (were the gateway itself)', () => {
    expect(siblingOf(`${BASE}/hq-api-trial3`, 'chat')).toBe(`${BASE}/chat`)
    expect(siblingOf(`${BASE}/hq-api-pr-12/`, 'signin')).toBe(`${BASE}/signin`)
  })
  it('no gateway configured gives no sibling', () => {
    expect(siblingOf('', 'signin')).toBe('')
  })
})
