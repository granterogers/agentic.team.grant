/**
 * How a stored repeat is said on the page: "every month", "every week", "every 2 weeks".
 *
 * QA of 7 December 2026 (R75 follow-up): My Tasks printed Postgres's own interval text, "every 1 mon" and
 * "every 7 days", for a repeat the chat had called "every month on the 1st" and "every Monday". The stored value is an
 * interval rendered by Postgres ('1 day', '7 days', '1 mon', '2 mons', '1 year'); anything this does not recognise is
 * shown as it came, rather than guessed at.
 */
export const everyWords = (interval) => {
  const said = String(interval ?? '').trim()
  const m = /^(\d+)\s+(day|days|mon|mons|month|months|year|years)$/i.exec(said)
  if (m === null) return said === '' ? '' : `every ${said}`
  const n = Number(m[1])
  const unit = m[2].toLowerCase()
  if (unit.startsWith('day')) {
    if (n === 1) return 'every day'
    if (n % 7 === 0) return n === 7 ? 'every week' : `every ${String(n / 7)} weeks`
    return `every ${String(n)} days`
  }
  if (unit.startsWith('mon')) return n === 1 ? 'every month' : `every ${String(n)} months`
  return n === 1 ? 'every year' : `every ${String(n)} years`
}
