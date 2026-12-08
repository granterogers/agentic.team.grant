/*
  A PROJECT IS CREATED ONCE PER PRESS (F22, F27; QA handoff 7 December 2026).

  The QA run pressed "Create project" and saw a 502: the office was busy with team turns and hq-api gave up waiting, but
  the project had been made. The tester pressed again, and again; ten projects with the same name arrived 1 to 7 seconds
  apart, because every press was a new request and the "Create it anyway" force stayed on after the first.

  Now one typed name carries one request id. The id is sent as `p_request`, and the office (migration 1150) answers a
  repeat of the same id with the project it already made, so a press after a timeout finds the first project instead of
  making a second. A transport failure (the office did not answer, or answered 5xx) is retried once with the same id;
  a refusal (a typed answer from the office) is not retried, because asking again would only be refused again.

  Kept apart from account.js, with no imports, so the rule can be tested without a browser.
*/

/** A fresh id for one typed name. */
export function newRequestId() {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

/** True when the office did not answer, as opposed to answering "no". */
export function didNotAnswer(error) {
  if (!(error instanceof Error)) return false
  if (error.name === 'Unreachable') return true
  return typeof error.status === 'number' && error.status >= 500
}

/** The slug part of the direct-upload source a new project starts with. */
export function uploadRef(name) {
  return `direct-upload:${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 48)}`
}

/**
 * Ask the office for one project, once.
 *
 * `act` is office.js's act (passed in so the rule is testable). `wait` is how long to pause before the single retry.
 */
export async function createProjectOnce(act, { name, request, force = false }, wait = 1500) {
  const args = {
    p_name: name,
    p_connector: 'upload',
    p_ref: uploadRef(name),
    p_request: request,
    ...(force ? { p_force: true } : {}),
  }
  try {
    return await act('create_project', args)
  } catch (error) {
    if (!didNotAnswer(error)) throw error
    await new Promise((resolve) => setTimeout(resolve, wait))
    try {
      return await act('create_project', args)
    } catch (again) {
      if (!didNotAnswer(again)) throw again
      const said = new Error(
        `The office did not answer, so "${name}" may not have been made yet. Press Create project again: it will not make a second one.`,
      )
      said.name = 'Unreachable'
      throw said
    }
  }
}
