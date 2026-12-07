/*
  A VOICE NOTE'S WORDS ARE ASKED BEFORE ITS RECORDING IS STORED (#375 item 7).

  The ask takes the thread's last waiting row, synchronously, before its first
  await (`chat.js` `ask`). Storing the recording is asynchronous. When the store
  was awaited first, a message typed in the other composer during that wait
  became the last waiting row, so the note's words were asked against it and
  the typed message was never asked at all.

  `ask` is started first and only then is `keep` awaited, so nothing can be
  written into the thread between the note's own row and the ask that takes it.
*/

/**
 * @param {() => Promise<unknown>} ask   starts the ask; must take its row before its first await
 * @param {() => Promise<unknown> | undefined} keep  stores the recording (optional)
 */
export const askThenKeep = async (ask, keep) => {
  const asked = ask()
  try {
    await keep?.()
  } finally {
    await asked
  }
}
