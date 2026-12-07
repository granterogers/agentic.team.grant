/*
  A permission the office now asks Google for that the live sign-in was never given (#510).

  Google grants permissions at the moment of consent. When Team HQ starts asking for one more (drive.file, for the
  weekly off-project copy), a sign-in made before that keeps working without it, and Settings used to show only
  "Disconnect Google" because the connection was healthy. The gateway's google_connection now lists what is missing
  (migration 1144), and the Google card says it in words and offers to ask Google again.
*/

const PLAIN = {
  'drive.file': 'create and keep its own files in your Drive, for the weekly backup copy',
  'drive.readonly': 'read your Drive',
  'gmail.readonly': 'read your mail',
  'gmail.compose': 'write drafts in your mail',
  'calendar.readonly': 'read your calendar',
  'calendar.events': 'add events to your calendar',
}

/** Google's permission address in words a person reads; the short name when there are none. */
export const plainPermission = (address) => {
  const short = String(address ?? '').replace(/^.*\/auth\//, '')
  return PLAIN[short] ?? short
}

/** The missing permissions from the gateway's answer: a list of addresses, or nothing. */
export const missingOf = (answer) =>
  Array.isArray(answer?.missing) ? answer.missing.filter((m) => typeof m === 'string' && m !== '') : []

/** The sentence under the Google card, or '' when nothing is missing. */
export const missingLine = (missing) => {
  if (!Array.isArray(missing) || missing.length === 0) return ''
  const names = missing.map(plainPermission)
  const what = names.length === 1 ? 'One more permission is needed' : `${names.length} more permissions are needed`
  return `${what}: to ${names.join('; to ')}. Nothing already connected is lost.`
}
