/*
  #444, owner decision 7 December 2026: an admitted answer a backup model wrote says so, in one sentence composed in code.
  Before this only the trace (`fallback_answer_admitted`) knew; the reader could not tell.
*/
import { describe, expect, it } from 'vitest'
import { unsupportedCommitment } from '../../src/agents/commitment.ts'
import { consequenceClaims } from '../../src/agents/consequence.ts'
import {
  admitFallbackAnswer,
  BACKUP_MODEL_NOTE,
  limitationAnswer,
  withBackupModelNote,
} from '../../src/agents/fallback-policy.ts'
import {
  claimsGrantSaid,
  claimsToHaveChangedTask,
  claimsToHaveMade,
  claimsToHaveRead,
  claimsToHaveSent,
  promisesToReachOut,
} from '../../src/agents/quality.ts'

const ANSWER = 'The deposit is £2,400, due on signing, per the venue contract.'

describe('the backup-model note (#444)', () => {
  it('follows an answer a backup model wrote, once, after a blank line', () => {
    const out = withBackupModelNote(ANSWER, { backupWrote: true, composedInCode: false })
    expect(out).toBe(`${ANSWER}\n\n${BACKUP_MODEL_NOTE}`)
    expect(out.split(BACKUP_MODEL_NOTE)).toHaveLength(2)
  })

  it('trips none of the claim checks, so it can never be the reason an answer is rewritten or held', () => {
    const body = withBackupModelNote(ANSWER, { backupWrote: true, composedInCode: false })
    expect(claimsGrantSaid(body)).toBeNull()
    expect(claimsToHaveSent(body)).toBeNull()
    expect(claimsToHaveMade(body)).toBeNull()
    expect(claimsToHaveChangedTask(body)).toBeNull()
    expect(promisesToReachOut(body)).toBeNull()
    expect(claimsToHaveRead(body)).toBeNull()
    expect(consequenceClaims(body)).toEqual([])
    expect(unsupportedCommitment(body)).toBeNull()
  })

  it('is not added twice', () => {
    const once = withBackupModelNote(ANSWER, { backupWrote: true, composedInCode: false })
    expect(withBackupModelNote(once, { backupWrote: true, composedInCode: false })).toBe(once)
  })

  it('is not added when the usual model wrote it', () => {
    expect(withBackupModelNote(ANSWER, { backupWrote: false, composedInCode: false })).toBe(ANSWER)
  })

  it('is not added to a sentence composed in code from the rows', () => {
    expect(withBackupModelNote(ANSWER, { backupWrote: true, composedInCode: true })).toBe(ANSWER)
  })

  it('is not added to nothing', () => {
    expect(withBackupModelNote('  ', { backupWrote: true, composedInCode: false })).toBe('  ')
  })

  it('the limitation composed in code already says the usual model was unavailable, so it needs none', () => {
    expect(limitationAnswer({ retrieved: [] })).toMatch(
      /the model I would normally use was not available/,
    )
  })

  it('claims no action and offers nothing, so an answer that carries it is admitted as before', () => {
    const asked = 'How much is the deposit for the venue?'
    const held = ['Venue contract: deposit £2,400 due on signing.']
    const input = {
      asked,
      retrieved: held,
      established: [asked, ...held].join('\n'),
      readOnly: true,
    }
    expect(admitFallbackAnswer({ ...input, answer: ANSWER }).ok).toBe(true)
    expect(
      admitFallbackAnswer({
        ...input,
        answer: withBackupModelNote(ANSWER, { backupWrote: true, composedInCode: false }),
      }).ok,
    ).toBe(true)
  })
})
