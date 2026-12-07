/*
  #375 item 7: a voice note's words are asked against the note's own row, even
  when the other composer sends a message while the recording is being stored.

  The thread below behaves as `chat.js` does where it matters: `ask` takes the
  last waiting row synchronously, before its first await. `keep` yields, and
  during that yield the other composer appends its own waiting row.
*/
import { describe, expect, it } from 'vitest'

const WHERE = '../../web/studio/bc/notesend.js'
const { askThenKeep } = (await import(WHERE)) as {
  askThenKeep: (ask: () => Promise<unknown>, keep?: () => Promise<unknown>) => Promise<void>
}

type Row = { id: string; said: string; waiting: boolean }

const world = () => {
  const thread: Row[] = []
  const asked: { said: string; row: string }[] = []
  const send = (id: string, said: string) => {
    thread.push({ id, said, waiting: true })
  }
  const ask = async (said: string) => {
    const row = thread.at(-1)
    if (row === undefined || !row.waiting) return
    row.waiting = false
    asked.push({ said, row: row.id })
    await Promise.resolve()
  }
  return { thread, asked, send, ask }
}

/* The other composer's message lands while the recording is being stored. */
const keepWhileOtherSends = (w: ReturnType<typeof world>) => async () => {
  await Promise.resolve()
  w.send('typed', 'typed in the dock')
  await w.ask('typed in the dock')
}

describe('R375_7 voice note ask order', () => {
  it('asks the note against its own row, and the typed message against its own', async () => {
    const w = world()
    w.send('note', 'the spoken words')
    await askThenKeep(() => w.ask('the spoken words'), keepWhileOtherSends(w))
    expect(w.asked).toEqual([
      { said: 'the spoken words', row: 'note' },
      { said: 'typed in the dock', row: 'typed' },
    ])
    expect(w.thread.every((r) => !r.waiting)).toBe(true)
  })

  it('control: keeping first lets the typed message take the note’s place', async () => {
    const w = world()
    w.send('note', 'the spoken words')
    await keepWhileOtherSends(w)()
    await w.ask('the spoken words')
    /* The typed row is asked, the note's row is left waiting for ever: the defect. */
    expect(w.thread.find((r) => r.id === 'note')?.waiting).toBe(true)
  })

  it('still asks when there is no recording to keep, and waits for the ask', async () => {
    const w = world()
    w.send('note', 'words')
    let done = false
    await askThenKeep(async () => {
      await w.ask('words')
      done = true
    })
    expect(done).toBe(true)
    expect(w.asked).toEqual([{ said: 'words', row: 'note' }])
  })

  it('waits for the ask even when storing the recording fails', async () => {
    const w = world()
    w.send('note', 'words')
    let done = false
    await expect(
      askThenKeep(
        async () => {
          await w.ask('words')
          done = true
        },
        async () => {
          throw new Error('storage full')
        },
      ),
    ).rejects.toThrow('storage full')
    expect(done).toBe(true)
  })
})
