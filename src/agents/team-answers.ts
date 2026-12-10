/**
 * What the colleagues said, judged in code before it is drawn together (ADR-0100).
 *
 * `docs/testing/capability-coverage.md`, "Routing and delegation", recorded the gap: specialist DISAGREEMENT and POOR
 * specialist output were not exercised. Exercising them found that the fan-in (`office.synthesise`) treated every branch
 * output as a good answer and every missing branch as something the model should phrase:
 *
 *   - an empty answer was relayed as "Oliver looked at this and came back with:" followed by nothing;
 *   - "I can't help with that" was relayed as if it were Oliver's finding;
 *   - one good branch beside one failed branch was relayed alone, and the failed part was never mentioned;
 *   - the failed branch's purpose ("what growth-director makes of it") was handed to the model, so a model that repeated
 *     it tripped the invention gate and the WHOLE answer, the good parts included, was withheld;
 *   - two colleagues who disagreed reached the person only if the model chose to say so: nothing checked that both sides
 *     survived, or that a figure in the answer was one somebody actually gave.
 *
 * Everything here is pure, so each property is tested without a model or a database (tests/agents/team-answers.test.ts).
 * Deliberately conservative: a detector that is unsure says nothing, and the cost of a miss is the behaviour the office
 * already had. The two expensive directions are guarded by controls in the tests: a good answer judged poor (it would be
 * left out) and a disagreement invented between two colleagues who were answering different parts of the question.
 */

import { STEP_ID_SHAPE } from './pause-words.ts'
import {
  claimsToHaveChangedTask,
  claimsToHaveMade,
  claimsToHaveSent,
  deliberationLeak,
  promisesToReachOut,
  straighten,
} from './quality.ts'

/** One colleague's answer, or the lead's own first reply (`lead: true`). */
export interface Voice {
  readonly name: string
  readonly body: string
  /** The output's evidence label: 'verified' (rests on records read), 'inferred' or 'speculative'. */
  readonly evidence: string
  readonly lead?: boolean
}

// ---- words --------------------------------------------------------------------------------------------------------------

/*
  Words that say nothing about WHAT an answer is about: function words, the verbs of asking and answering, and the
  office's own words for the hand-off. Four letters and up only, because shorter words are dropped anyway.
*/
const STOP = new Set(
  `about above after again against also although among another anyone anything around asked asking away back
  because been before being below between both came cannot come could does doing done down each either else enough
  even ever every from further gave give given goes going gone good have having here hers herself himself into
  itself just know known like look looked looking made make makes making many maybe more most much must need
  needs neither never next none nothing only onto other others ours ourselves over please quite rather really said
  same says seem seems should since some something still such sure take tell than that their theirs them themselves
  then there these they thing things think this those though through thus told took toward under until upon very
  want wants well went were what whatever when where whether which while whom whose will with within without would
  your yours yourself colleague colleagues team find found work check checked answer answers question reply first
  okay right yeah also`
    .split(/\s+/)
    .filter((w) => w !== ''),
)

/** Months are a unit, not a subject: two dates in March are not about the same thing. */
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]
const MONTH_STEM = /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/

/*
  Words that name a measure rather than a thing measured. "The venue costs £4,000" and "catering costs £3,000" share
  "costs" and are not about the same thing; they are excluded from the SUBJECT a figure is matched on.
*/
const MEASURE = new Set(
  `cost costs costing price prices priced total totals amount amounts figure figures number numbers estimate
  estimated roughly approximately approx around per each head heads day days week weeks month months year years
  date dates time times hour hours pounds dollars euros percent cent`
    .split(/\s+/)
    .filter((w) => w !== ''),
)

const plain = (s: string): string => straighten(String(s ?? ''))

/** The content words of a text: lower case, four letters and up, without the words above. */
export const contentWords = (text: string): string[] =>
  (
    plain(text)
      .toLowerCase()
      .match(/[a-z][a-z'-]{3,}/g) ?? []
  )
    .map((w) => w.replace(/'s$/, '').replace(/'$/, ''))
    .filter((w) => w.length >= 4 && !STOP.has(w))

/** A crude stem: the first five letters, so "venue" meets "venues" and "afford" meets "affordable". */
const stem = (w: string): string => w.slice(0, 5)

const sentencesOf = (text: string): string[] =>
  plain(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s !== '')

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whether `name` appears in `text` as a word (or its first word does, when that is longer than two letters). */
export const names = (text: string, name: string): boolean => {
  const said = plain(text).toLowerCase()
  const whole = name.trim().toLowerCase()
  if (whole === '') return false
  // "the growth director" is named by the whole phrase only: its first word is an article, not a name.
  const first = whole.startsWith('the ') ? '' : (whole.split(/\s+/)[0] ?? '')
  return [whole, first.length > 2 ? first : '']
    .filter((w) => w !== '')
    .some((w) => new RegExp(`(^|[^a-z])${escapeRe(w)}([^a-z]|$)`).test(said))
}

/** A person's name as a reply says it: a slug with no staff row reads "the growth director", never "growth-director". */
export const spoken = (name: string, agent: string): string =>
  name.trim() !== '' && name !== agent ? name.trim() : `the ${agent.replace(/-/g, ' ')}`

// ---- poor output --------------------------------------------------------------------------------------------------------

export type PoorKind = 'empty' | 'refusal' | 'working-notes' | 'off-topic' | 'other-project'

export interface Poor {
  readonly kind: PoorKind
  /** For 'other-project', the project the answer was about. */
  readonly detail?: string
}

const REFUSAL =
  /^(?:(?:i'?m\s+|i\s+am\s+)?sorry[,.!]?\s*(?:but\s+)?)?(?:unfortunately,?\s*)?(?:i|we)\s*(?:can(?:no|')?t|can\s+not|am\s+unable\s+to|'m\s+unable\s+to|are\s+unable\s+to|am\s+not\s+able\s+to|'m\s+not\s+able\s+to|won't\s+be\s+able\s+to|will\s+not\s+be\s+able\s+to|do(?:n't|\s+not)\s+have\s+(?:enough\s+|any\s+|the\s+)?(?:information|access|data|details|context))\b/i

/**
 * Is this colleague's answer one the person should not be handed as an answer?
 *
 * In order, cheapest and surest first:
 *   empty          nothing, or nothing but punctuation;
 *   working-notes  a compiled step name (`s4:draft.create`) or the model planning out loud / writing a tool call;
 *   refusal        it opens by saying it cannot help and says almost nothing else: no figure, fewer than eight content
 *                  words after the first sentence (a first sentence with "but" in it is a partial answer, not a refusal);
 *   other-project  it names another of the office's projects, not one the question named, and never names the
 *                  project it was asked in;
 *   off-topic      a substantial answer (twelve content words and up) that shares not one content word with a question
 *                  that has at least two. A short answer is never judged off-topic: "Yes, £12,000 is left" says too
 *                  little to tell.
 */
export function poorAnswer(
  body: string,
  objective: string,
  projects: { readonly here: string | null; readonly others: readonly string[] } = {
    here: null,
    others: [],
  },
): Poor | null {
  const text = plain(body).trim()
  if (text === '' || !/[a-z0-9]/i.test(text)) return { kind: 'empty' }

  if (STEP_ID_SHAPE.test(text) || deliberationLeak(text) !== null) return { kind: 'working-notes' }

  const all = sentencesOf(text)
  const opening = all[0] ?? ''
  const rest = all.slice(1).join(' ')
  if (
    REFUSAL.test(opening) &&
    !/\b(?:but|however|although|though|except)\b/i.test(opening) &&
    figuresIn(rest).length === 0 &&
    contentWords(rest).length < 8
  ) {
    return { kind: 'refusal' }
  }

  const here = projects.here?.trim() ?? ''
  if (here.length >= 3 && !names(text, here)) {
    const asked = plain(objective).toLowerCase()
    const other = projects.others.find(
      (p) =>
        p.trim().length >= 3 &&
        p.trim().toLowerCase() !== here.toLowerCase() &&
        !asked.includes(p.trim().toLowerCase()) &&
        new RegExp(`(^|[^a-z0-9])${escapeRe(p.trim().toLowerCase())}([^a-z0-9]|$)`).test(
          text.toLowerCase(),
        ),
    )
    if (other !== undefined) return { kind: 'other-project', detail: other.trim() }
  }

  const asked = new Set(contentWords(objective).map(stem))
  const said = contentWords(text)
  if (asked.size >= 2 && said.length >= 12 && !said.some((w) => asked.has(stem(w)))) {
    return { kind: 'off-topic' }
  }
  return null
}

// ---- what is missing, said in code ---------------------------------------------------------------------------------------

export interface Missing {
  readonly name: string
  readonly why: 'failed' | 'cancelled' | 'unfinished' | PoorKind
  readonly detail?: string
}

/**
 * One sentence for a colleague whose part is not in the answer, naming who and why.
 *
 * Composed here and never by the model (#233): a model told "Ruby's part failed" writes "Ruby thinks…" often enough
 * that the invention gate had to exist, and naming the missing colleague in code is what lets the reply say whose part
 * is missing without giving the model a name to misuse.
 */
export function missingSentence(m: Missing): string {
  const n = m.name
  switch (m.why) {
    case 'failed':
      return `${n} did not come back with an answer (that part of the work failed), so it is unanswered.`
    case 'cancelled':
      return `${n}'s part was cancelled before it produced anything, so it is unanswered.`
    case 'unfinished':
      return `${n} had not finished by the time I had to answer, so that part is unanswered for now.`
    case 'empty':
      return `${n} came back with nothing, so that part is unanswered.`
    case 'refusal':
      return `${n} came back saying they could not help with this, so that part is unanswered.`
    case 'working-notes':
      return `${n} came back with working notes rather than an answer, so I have left them out and that part is unanswered.`
    case 'off-topic':
      return `${n}'s answer was not about this question, so I have left it out and that part is unanswered.`
    case 'other-project':
      return `${n}'s answer was about ${m.detail ?? 'another project'}, not this one, so I have left it out and that part is unanswered.`
  }
}

/** Each usable answer, attributed and verbatim: nothing paraphrased, nothing dropped, nothing averaged. */
export const relay = (
  usable: readonly { readonly name: string; readonly body: string }[],
): string =>
  usable.map((u) => `${u.name} looked at this and came back with:\n\n${u.body.trim()}`).join('\n\n')

// ---- figures -----------------------------------------------------------------------------------------------------------

export type FigureKind = 'money' | 'percent' | 'date' | 'count'
export interface Figure {
  readonly kind: FigureKind
  readonly value: string
}

const pad = (n: number): string => String(n).padStart(2, '0')
const monthNo = (m: string): number => MONTHS.findIndex((x) => x.startsWith(m.slice(0, 3))) + 1

/** The figures a text states: money, percentages, dates (month and day) and plain numbers, normalised for comparison. */
export function figuresIn(text: string): Figure[] {
  let t = plain(text).toLowerCase()
  const out: Figure[] = []
  t = t.replace(
    /([£$€])\s?(\d[\d,]*(?:\.\d+)?)\s?(k|m|bn)?\b/g,
    (_all, cur: string, n: string, mult: string | undefined) => {
      const times = mult === 'k' ? 1e3 : mult === 'm' ? 1e6 : mult === 'bn' ? 1e9 : 1
      out.push({ kind: 'money', value: `${cur}${String(Number(n.replace(/,/g, '')) * times)}` })
      return ' '
    },
  )
  t = t.replace(/(\d+(?:\.\d+)?)\s?(?:%|per\s?cent\b)/g, (_all, n: string) => {
    out.push({ kind: 'percent', value: `${String(Number(n))}%` })
    return ' '
  })
  t = t.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_all, _y: string, m: string, d: string) => {
    out.push({ kind: 'date', value: `${m}-${d}` })
    return ' '
  })
  const month = `(${MONTHS.map((m) => m.slice(0, 3)).join('|')})[a-z]*`
  t = t.replace(
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${month}\\b`, 'g'),
    (_all, d: string, m: string) => {
      out.push({ kind: 'date', value: `${pad(monthNo(m))}-${pad(Number(d))}` })
      return ' '
    },
  )
  t = t.replace(
    new RegExp(`\\b${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'g'),
    (_all, m: string, d: string) => {
      out.push({ kind: 'date', value: `${pad(monthNo(m))}-${pad(Number(d))}` })
      return ' '
    },
  )
  for (const m of t.matchAll(/\b\d[\d,]*(?:\.\d+)?\b/g)) {
    out.push({ kind: 'count', value: String(Number(m[0].replace(/,/g, ''))) })
  }
  return out
}

/**
 * Figures the answer states that none of its sources gave.
 *
 * "Use ONLY what they wrote" made checkable: two colleagues who said £4,000 and £6,500 must not reach the person as
 * "about £5,250". A plain number in the answer may match any number a source gave ("4,000 pounds" for "£4,000").
 */
export function inventedFigures(answer: string, sources: readonly string[]): string[] {
  const known = new Set<string>()
  for (const f of sources.flatMap(figuresIn)) {
    known.add(`${f.kind}:${f.value}`)
    if (f.kind !== 'date') known.add(`num:${f.value.replace(/^[£$€]/, '').replace(/%$/, '')}`)
  }
  return figuresIn(answer)
    .filter(
      (f) =>
        !known.has(`${f.kind}:${f.value}`) && !(f.kind === 'count' && known.has(`num:${f.value}`)),
    )
    .map((f) => f.value)
}

// ---- disagreement ------------------------------------------------------------------------------------------------------

const ACTS = String.raw`(?:afford|do|manage|cover|take|support|staff|deliver|go\s+ahead|proceed|absorb|fit|run|host|meet|make)`
const STOCK = '(?:capacity|budget|people|staff|room|headroom|money|time|resources|cash)'

const YES: readonly RegExp[] = [
  new RegExp(
    String.raw`\b(?:we|you|they|it)\s+(?:can|could)\s+(?:easily\s+|comfortably\s+)?${ACTS}\b`,
    'i',
  ),
  new RegExp(
    String.raw`\b${STOCK}\s+(?:allows?|covers?|can\s+(?:absorb|cover|take|stretch)|has\s+room|is\s+enough|are\s+enough)\b`,
    'i',
  ),
  /\bthere(?:\s+is|'s|\s+are)\s+(?:enough|room|plenty|spare)\b/i,
  new RegExp(
    String.raw`\b(?:we|you)\s+have\s+(?:enough|plenty|spare|the\s+${STOCK}|${STOCK})\b`,
    'i',
  ),
  /\b(?:is|are|it's)\s+(?:affordable|feasible|doable|possible|achievable|within\s+(?:the\s+)?(?:budget|capacity))\b/i,
  /^\s*yes\b/i,
]
const NO: readonly RegExp[] = [
  new RegExp(
    String.raw`\b(?:we|you|they|it)\s+(?:can(?:no|')?t|can\s+not|could(?:n't|\s+not))\s+(?:easily\s+)?${ACTS}\b`,
    'i',
  ),
  new RegExp(
    String.raw`\b(?:does|do)(?:n't|\s+not)\s+(?:allow|cover|stretch|have\s+(?:the\s+|enough\s+|any\s+)?${STOCK})\b`,
    'i',
  ),
  /(?:\bnot|n't)\s+enough\b/i,
  new RegExp(String.raw`\bno\s+(?:spare\s+)?${STOCK}\b`, 'i'),
  /\b(?:over|beyond|exceeds?|exceeding)\s+(?:the\s+|our\s+)?(?:budget|capacity)\b/i,
  /\b(?:is|are|it's)\s*(?:not|n't)\s+(?:affordable|feasible|doable|possible|achievable|within)\b/i,
  /\b(?:isn't|aren't)\s+(?:affordable|feasible|doable|possible|achievable|within)\b/i,
  /\b(?:should|must)(?:n't|\s+not)\s+(?:go\s+ahead|proceed)\b/i,
  /^\s*no\b[,.!]/i,
]

/** A voice's yes-or-no on whether the thing can go ahead, with the sentence that said it, or null when it gave none or both. */
export function verdictOf(
  text: string,
): { readonly verdict: 'yes' | 'no'; readonly said: string } | null {
  let yes: string | null = null
  let no: string | null = null
  for (const s of sentencesOf(text)) {
    if (NO.some((r) => r.test(s))) no ??= s
    else if (YES.some((r) => r.test(s))) yes ??= s
  }
  if (yes !== null && no === null) return { verdict: 'yes', said: yes }
  if (no !== null && yes === null) return { verdict: 'no', said: no }
  return null
}

export interface Conflict {
  readonly kind: 'verdict' | 'figure'
  readonly a: Voice
  readonly b: Voice
  /** "on whether this can go ahead", "about the venue". */
  readonly about: string
  readonly aSaid: string
  readonly bSaid: string
  readonly aFigures: readonly string[]
  readonly bFigures: readonly string[]
}

const subjectOf = (sentence: string): Set<string> =>
  new Set(
    contentWords(sentence)
      .filter((w) => !MEASURE.has(w) && !MONTH_STEM.test(w))
      .map(stem),
  )

/**
 * Where two voices contradict each other.
 *
 *   verdict  one says it can go ahead and the other says it cannot ("the budget allows it" / "we do not have the
 *            capacity"). Answering different parts of one question is still a disagreement about the question, and the
 *            person needs both halves side by side.
 *   figure   two sentences, one from each, give figures of the same kind for the same subject and share no value
 *            ("the venue costs £4,000" / "the venue will be £6,500"). A shared subject word is required, so two
 *            colleagues quoting different numbers about different things are not set against each other.
 */
export function conflictsBetween(a: Voice, b: Voice): Conflict[] {
  const found: Conflict[] = []
  const va = verdictOf(a.body)
  const vb = verdictOf(b.body)
  if (va !== null && vb !== null && va.verdict !== vb.verdict) {
    found.push({
      kind: 'verdict',
      a,
      b,
      about: 'on whether this can go ahead',
      aSaid: va.said,
      bSaid: vb.said,
      aFigures: [],
      bFigures: [],
    })
  }
  const seen = new Set<string>()
  for (const sa of sentencesOf(a.body)) {
    const fa = figuresIn(sa)
    if (fa.length === 0) continue
    const subjA = subjectOf(sa)
    for (const sb of sentencesOf(b.body)) {
      const fb = figuresIn(sb)
      if (fb.length === 0) continue
      const shared = [...subjectOf(sb)].filter((w) => subjA.has(w))
      if (shared.length === 0) continue
      for (const kind of ['money', 'percent', 'date', 'count'] as const) {
        const xa = fa.filter((f) => f.kind === kind).map((f) => f.value)
        const xb = fb.filter((f) => f.kind === kind).map((f) => f.value)
        if (xa.length === 0 || xb.length === 0 || xa.some((x) => xb.includes(x))) continue
        const word =
          contentWords(sa).find((w) => shared.includes(stem(w)) && !MEASURE.has(w)) ??
          shared[0] ??
          ''
        if (seen.has(word)) continue
        seen.add(word)
        found.push({
          kind: 'figure',
          a,
          b,
          about: `about the ${word}`,
          aSaid: sa,
          bSaid: sb,
          aFigures: xa,
          bFigures: xb,
        })
      }
    }
  }
  return found
}

/** Every contradiction among the voices, pair by pair, in the order they were given. */
export function conflictsAmong(voices: readonly Voice[]): Conflict[] {
  const out: Conflict[] = []
  for (let i = 0; i < voices.length; i++) {
    for (let j = i + 1; j < voices.length; j++) {
      const a = voices[i]
      const b = voices[j]
      if (a !== undefined && b !== undefined) out.push(...conflictsBetween(a, b))
    }
  }
  return out
}

const RANK: Readonly<Record<string, number>> = { verified: 2, inferred: 1, speculative: 0 }
const rank = (v: Voice): number => RANK[v.evidence] ?? 1
const quote = (s: string): string => `"${s.trim().replace(/\s+/g, ' ').slice(0, 220)}"`

/**
 * Which side to go on, by the office's own evidence labels, or that neither is firmer.
 *
 * The office already says how much an answer rests on: an output is `verified` when it rests on records that were read,
 * `inferred` when it is judgement. That is the only basis the code has for preferring one colleague over another, so it
 * is the only one used; with equal labels nothing is picked and nothing is split, and the person is told what would
 * settle it.
 */
export function whichToGoOn(a: Voice, b: Voice): string {
  const [strong, weak] = rank(a) >= rank(b) ? [a, b] : [b, a]
  if (rank(strong) === rank(weak)) {
    return (
      'Neither answer rests on firmer evidence than the other, so I have not picked one or split the difference: ' +
      'it needs checking at the source before anyone acts on it.'
    )
  }
  if (strong.lead === true) {
    return `My answer rested on records I read and ${weak.name}'s did not, so go on mine until ${weak.name} has checked it.`
  }
  if (weak.lead === true) {
    return `${strong.name}'s answer rests on records they read and mine did not, so go on ${strong.name}'s.`
  }
  return `${strong.name}'s answer rests on records they read and ${weak.name}'s does not, so ${strong.name}'s is the one to go on until ${weak.name} has checked it.`
}

/** The conflict, said plainly: who said what, in their own words, and which to go on. */
export function conflictSentence(c: Conflict): string {
  const said =
    c.a.lead === true
      ? `That is not what I said in my first reply ${c.about}. I said: ${quote(c.aSaid)} ${c.b.name} says: ${quote(c.bSaid)}`
      : `${c.a.name} and ${c.b.name} do not agree ${c.about}. ${c.a.name}: ${quote(c.aSaid)} ${c.b.name}: ${quote(c.bSaid)}`
  return `${said} ${whichToGoOn(c.a, c.b)}`
}

const DISAGREES =
  /\b(?:disagree|disagrees|disagreement|do(?:es)?(?:n't|\s+not)\s+agree|differ|differs|different|conflict|conflicting|contradict|contradicts|whereas|on\s+the\s+other\s+hand|not\s+the\s+same)\b/i

/**
 * Why a drawn-together answer does not keep both sides of this conflict, or null when it does.
 *
 * Both names, every figure each side gave, and a word that says they disagree. An answer that names both people and
 * both numbers but presents them as if they agreed is still a silent choice.
 */
export function dropsASide(answer: string, c: Conflict): string | null {
  for (const v of [c.a, c.b]) {
    if (v.lead === true) continue
    if (!names(answer, v.name))
      return `it does not name ${v.name}, one side of a disagreement ${c.about}`
  }
  const stated = new Set(figuresIn(answer).map((f) => f.value))
  const missing = [...c.aFigures, ...c.bFigures].filter((f) => !stated.has(f))
  if (missing.length > 0) {
    return `it leaves out ${missing.join(', ')}, a figure one side gave ${c.about}`
  }
  if (!DISAGREES.test(plain(answer))) {
    return `it does not say that ${c.a.name} and ${c.b.name} disagree ${c.about}`
  }
  return null
}

/**
 * Why the model's drawn-together answer may not be sent, or null when it may.
 *
 * Every refusal falls back to `relay` in the caller, which delivers each good answer verbatim and attributed: the good
 * parts always arrive, and nothing is retried.
 */
export function synthesisProblem(
  answer: string,
  usable: readonly Voice[],
  conflicts: readonly Conflict[],
  objective: string,
): string | null {
  const text = plain(answer).trim()
  if (text === '') return 'the model wrote nothing'
  /*
    NOT required: that the answer names every colleague. "Together they find the deposit is the main exposure" is a good
    drawn-together answer that names nobody, and refusing it sent the person every colleague's words unsummarised
    (critical proof message-ordering, 10 December 2026). A missing name is not evidence a finding was dropped. Names ARE
    required where it matters, for each side of a disagreement (dropsASide, below).
  */
  for (const c of conflicts) {
    if (c.a.lead === true || c.b.lead === true) continue
    const why = dropsASide(text, c)
    if (why !== null) return why
  }
  const invented = inventedFigures(text, [...usable.map((v) => v.body), objective])
  if (invented.length > 0) return `it states ${invented.join(', ')}, which nobody gave`
  if (STEP_ID_SHAPE.test(text) || deliberationLeak(text) !== null) {
    return 'it carries working notes rather than an answer'
  }
  for (const claims of [
    claimsToHaveSent,
    claimsToHaveMade,
    claimsToHaveChangedTask,
    promisesToReachOut,
  ]) {
    const claim = claims(text)
    if (claim !== null && !usable.some((v) => claims(v.body) !== null)) {
      return `it claims something nobody reported doing ("${claim.slice(0, 80)}")`
    }
  }
  return null
}
