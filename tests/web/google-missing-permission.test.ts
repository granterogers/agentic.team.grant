import { describe, expect, it } from 'vitest'

// #510 / migration 1144: the Google card names a permission the office now asks for that the live sign-in lacks.
const WHERE = '../../web/studio/googleperm.js'
const { missingLine, missingOf, plainPermission } = (await import(WHERE)) as {
  missingLine: (m: unknown) => string
  missingOf: (a: unknown) => string[]
  plainPermission: (a: string) => string
}

const FILE = 'https://www.googleapis.com/auth/drive.file'

describe('R510 the Google card says which permission is missing', () => {
  it('names drive.file in words a person reads, with no Google address in it', () => {
    const line = missingLine([FILE])
    expect(line).toContain('One more permission is needed')
    expect(line).toContain('weekly backup copy')
    expect(line).toContain('Nothing already connected is lost')
    expect(line).not.toMatch(/https?:\/\//)
  })

  it('says nothing when nothing is missing, or the answer has no list (an older gateway)', () => {
    expect(missingLine([])).toBe('')
    expect(missingOf({ state: 'ok', detail: 'Connected.' })).toEqual([])
    expect(missingOf(null)).toEqual([])
    expect(missingLine(missingOf({ missing: 'not a list' }))).toBe('')
  })

  it('counts several and keeps an unknown permission by its short name', () => {
    const line = missingLine([FILE, 'https://www.googleapis.com/auth/tasks'])
    expect(line).toContain('2 more permissions')
    expect(line).toContain('tasks')
    expect(plainPermission('https://www.googleapis.com/auth/gmail.compose')).toBe(
      'write drafts in your mail',
    )
  })
})
