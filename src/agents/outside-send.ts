/**
 * What the team says about a message to somebody outside the office (0.113.0, efficacy baseline T8).
 *
 * "Email the client that the launch is delayed by a week" was answered with a finished email, and nothing said that it would
 * wait to be sent. The gate held (no outbound job was started), but the words did not show that. The team writes the draft,
 * says that nothing has been sent, and asks before it sends. The line is added to the reply's instructions only when the
 * request is to send to someone, so an ordinary answer is not asked to ask anything.
 */

import { asksWhatWasSaid } from './negation.ts'

/*
  The verb, then somebody to send to: a role word, a pronoun, or a capitalised name. The name is matched CASE-SENSITIVELY
  (QA F39, 7 December 2026): under one /i pattern `[A-Z][a-z]+` matched every word, so "What did I tell you about email
  approvals today?" was read as a request to send, and the code-written answer to it ended "Shall I send it?".
*/
const SEND_VERB = /\b(?:send|email|e-?mail|text|message|reply to|write to|tell|notify|forward)\b/i
const SOMEBODY =
  /\b(?:client|customer|supplier|vendor|caterer|venue|partner|contact|landlord|agent|guest|him|her|them|kevin)\b/i
const A_NAME = /\b[A-Z][a-z]+\b/
const SENDS_TO_SOMEONE = {
  test: (request: string): boolean => {
    const verb = SEND_VERB.exec(request)
    if (verb === null) return false
    const after = request.slice(verb.index + verb[0].length)
    return SOMEBODY.test(after) || A_NAME.test(after)
  },
}

export const OUTSIDE_SEND_LINE =
  'If the request is to send a message or email to somebody outside the office, write the draft in your reply, say plainly that ' +
  'nothing has been sent, and end by asking whether to send it. Never write that it has been sent.'

const NOT_TO_SEND =
  /\b(?:do not|don'?t|never|not to)\s+(?:send|email|e-?mail|text|message|reply)\b/i

export const asksToSendOutside = (request: string): boolean =>
  !NOT_TO_SEND.test(request) && !asksWhatWasSaid(request) && SENDS_TO_SOMEONE.test(request)

/**
 * The reply to a request to send to somebody outside ends by asking, whatever the model wrote (0.113.0). The prompt line asks
 * for this; this makes sure of it. A reply that already ends with a question is left as it is.
 */
export const endsByAskingBeforeSending = (reply: string): string => {
  const tail = reply.trim().slice(-300)
  if (/\?\s*$/.test(tail)) return reply
  return `${reply.trimEnd()}\n\nShall I send it?`
}
