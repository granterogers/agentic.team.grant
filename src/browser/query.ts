/**
 * What to search for, and what a page must be about to be kept (ADR-0107).
 *
 * Live run on the TEST office, 11 December 2026. Asked "Research the current state of home battery storage for solar in
 * the UK: typical prices, the main products, and the payback period. Cite your sources.", web research sent the WHOLE
 * SENTENCE to the search engine. GOV.UK's search answered with "Check if you need a UK visa", "Universal Credit",
 * "Research and statistics" and "Accessibility statement", and all four were kept with the project and cited.
 *
 * Two pure functions stop both halves of that:
 *
 *   - `researchQuery` turns a request into a search: the instruction words go ("research", "cite your sources", "the
 *     current state of", "typical", "please", "for this project"...), the subject and its qualifiers stay, the place is
 *     put first, and a request that lists its parts ("prices, products and payback") becomes at most three searches.
 *   - `aboutTheSubject` decides whether a page read is about that subject: its title and text must hold the subject's
 *     key terms (light stems), at least its main noun phrase. A page that does not is not kept and not cited.
 *
 * Deterministic and table-tested (tests/browser/query.test.ts) because a model choosing the query would be a second,
 * unaccountable search engine in front of the first.
 */

/** Words that are always written in capitals in a query. */
const ACRONYMS = new Set(
  'uk us usa eu un vat ev evs ai hmrc nhs gdpr api seo crm erp kwh mw gw pv dvla dwp ira ofgem ofsted'.split(
    ' ',
  ),
)

/** Places that are put first in a query and never count as the subject. */
const PLACES: readonly (readonly [RegExp, string])[] = [
  [/\b(?:the\s+)?(?:uk|united kingdom|great britain|britain)\b/, 'UK'],
  // "us" is a pronoun once lower-cased: a capitalised US is turned into "usa" before that (see `stripped`).
  [/\b(?:the\s+)?(?:usa|united states(?: of america)?|america)\b/, 'US'],
  [/\b(?:the\s+)?(?:eu|european union)\b/, 'EU'],
  [/\beurope\b/, 'Europe'],
  [/\bengland\b/, 'England'],
  [/\bscotland\b/, 'Scotland'],
  [/\bwales\b/, 'Wales'],
  [/\bnorthern ireland\b/, 'Northern Ireland'],
  [/\bireland\b/, 'Ireland'],
  [/\blondon\b/, 'London'],
  [/\bmanchester\b/, 'Manchester'],
  [/\bcanada\b/, 'Canada'],
  [/\baustralia\b/, 'Australia'],
  [/\bgermany\b/, 'Germany'],
  [/\bfrance\b/, 'France'],
]

/*
  The instruction words, removed in this order. Each is a whole phrase on word boundaries, so a subject word that merely
  contains one ("researcher", "sourced") is never cut.
*/
const INSTRUCTIONS: readonly RegExp[] = [
  // Whole trailing requests about the answer rather than the subject.
  /\b(?:and\s+)?(?:please\s+)?(?:cite|list|give|include|add|show|provide|name)\s+(?:your|the|all|any|some|its|their)?\s*(?:sources?|citations?|references?|links?)\b(?:\s+(?:for|to)\s+(?:everything|each|all|it|them|claims?|figures?))?/g,
  /\b(?:with|including)\s+(?:sources?|citations?|references?|links?)\b/g,
  /\b(?:be\s+(?:brief|concise|thorough|specific)|keep\s+it\s+(?:short|brief)|in\s+(?:detail|depth)|briefly|thoroughly)\b/g,
  /\b(?:for|on behalf of)\s+(?:this|the|our|my|that)\s+(?:project|client|team|job|proposal|bid|report)\b/g,
  /\b(?:for|to)\s+me\b/g,
  /\b(?:thanks|thank\s+you|cheers|please|pls|kindly)\b/g,
  // Openers.
  /\b(?:hey|hi|hello)\b/g,
  /\b(?:can|could|would|will)\s+(?:you|someone|somebody|the\s+team)\b/g,
  /\bi(?:'d|\s+would)?\s+(?:like|love|want|need)\s+(?:you\s+|someone\s+|the\s+team\s+)?to\b/g,
  /\bi(?:'m|\s+am)\s+(?:looking\s+for|interested\s+in|curious\s+about|wondering\s+about)\b/g,
  /\b(?:help\s+me|let\s+me\s+know|tell\s+me|show\s+me|give\s+me|get\s+me|send\s+me|find\s+me)\b(?:\s+(?:about|on|what|how))?/g,
  /\b(?:do|carry\s+out|run)\s+(?:some\s+|a\s+(?:bit\s+of\s+)?)?(?:desk\s+|web\s+|online\s+)?research\b(?:\s+(?:on|into|about))?/g,
  /\b(?:research|investigate|look\s+into|look\s+up|look\s+at|dig\s+into|explore|find\s+out(?:\s+about)?|find|search(?:\s+the\s+web)?(?:\s+for)?|google|check(?:\s+out)?|scope\s+out|read\s+up\s+on|summari[sz]e|compile|put\s+together|prepare|draft)\b/g,
  /\b(?:write|produce|create|make)\s+(?:up\s+)?(?:me\s+)?(?:a|an|the)?\s*(?:short\s+|brief\s+|quick\s+|detailed\s+|one-page\s+)?(?:report|summary|overview|note|brief|briefing|document|doc|memo|write-?up|comparison)?\s*(?:on|about|of|into|comparing)?\b/g,
  /\b(?:a|an|the)\s+(?:short\s+|brief\s+|quick\s+|detailed\s+)?(?:report|summary|overview|briefing|rundown|write-?up|breakdown)\s+(?:on|about|of|into)\b/g,
  // Framing that is about the moment, not the subject.
  /\bwhat(?:'s|\s+is|\s+are|\s+were|\s+was)?\s+(?:the\s+)?(?:current\s+)?(?:state|status|situation|landscape|picture)\s+(?:of|for|on|in)\b/g,
  /\b(?:the\s+)?(?:current|present|latest|recent)\s+(?:state|status|situation|landscape|picture|news|developments?)\s+(?:of|for|on|in|with)\b/g,
  /\b(?:the\s+)?(?:state|status|landscape)\s+of\b/g,
  /\b(?:the\s+)?latest\s+(?:on|about)\b/g,
  /\b(?:currently|nowadays|these\s+days|right\s+now|at\s+the\s+moment|today|at\s+present|this\s+year)\b/g,
  /\b(?:the\s+)?(?:current|latest|recent|present)\b/g,
  // Question frames.
  /\b(?:and\s+)?(?:what|how)\s+(?:it|this|that|they)\s+(?:means?|affects?|changes?)\b/g,
  /\b(?:what|which|who|where|when|how|why)(?:'s|\s+(?:is|are|was|were|do|does|did|can|could|should|would|will|much|many|long|often))*\b/g,
  /\b(?:is|are)\s+(?:it|they|there)\s+(?:worth\s+it)?\b/g,
  // Modifiers that say how much, not what.
  /\b(?:typical(?:ly)?|usual(?:ly)?|average|overall|generally|roughly|approximately|approx|about|around|some|any|various|different|main|major|leading|important|relevant|useful)\b/g,
]

/** Words that hold a sentence together and are never a search term. */
const GLUE = new Set(
  'a an the of for in on to and or with about into from by at as its it this that these those their our my your his her is are be been being was were do does did there here than then so such also just very really any some each every all both either per vs versus etc eg ie up out over under between within across among me us you we they them he she i'.split(
    ' ',
  ),
)

/*
  Modifiers that are part of a subject's wording but are not what a page must be about: a page about "battery storage"
  is about "home battery storage" for our purposes. Kept in the query, left out of the relevance test.
*/
const GENERIC = new Set(
  'best top good home homes domestic residential household small large big new old cheap cheaper cheapest affordable modern smart local national international global online simple easy quick free full whole private public current latest options option types type kinds kind ways way things thing people companies company business businesses market'.split(
    ' ',
  ),
)

/** A light stem: plural, -ing and a final e, so battery / batteries, price / prices / pricing meet. */
export function stem(word: string): string {
  let w = word.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (w.length <= 3) return w
  if (w.endsWith('ies') && w.length > 4) w = `${w.slice(0, -3)}y`
  else if (/(?:ss|sh|ch|x|z)es$/.test(w)) w = w.slice(0, -2)
  else if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is'))
    w = w.slice(0, -1)
  if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3)
  if (w.endsWith('e') && w.length > 4) w = w.slice(0, -1)
  return w
}

const words = (s: string): string[] => s.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) ?? []

const tidy = (s: string): string =>
  s
    .replace(/\s+/g, ' ')
    .replace(/\s+([,;:])/g, '$1')
    .replace(/^[\s,;:.!?&-]+|[\s,;:.!?&-]+$/g, '')
    .trim()

/** The words of a phrase that carry meaning, in order, without glue. */
const contentOf = (s: string): string[] =>
  words(s)
    .map((w) => w.replace(/'s$/, '').replace(/'/g, ''))
    .filter((w) => w !== '' && !GLUE.has(w))

export interface ResearchQuery {
  /** The subject as a phrase, for the sentences a person reads ("home battery storage for solar"). */
  readonly about: string
  /** The place, put first in every query, or empty. */
  readonly place: string
  /** The listed parts of the ask ("prices", "products", "payback period"), at most a few. */
  readonly facets: readonly string[]
  /** The one search that covers everything. */
  readonly query: string
  /** The searches to make: one, or one per listed part (at most three). */
  readonly queries: readonly string[]
  /** Stems a kept page must hold (the main noun phrase). */
  readonly core: readonly string[]
  /** Stems of the qualifier ("for solar"): a kept page must hold at least one, when there is one. */
  readonly qualifiers: readonly string[]
  /** Every stem the subject and its parts name: for passages and links. */
  readonly terms: readonly string[]
}

const MAX_WORDS = 12

const capWords = (s: string, max = MAX_WORDS): string => s.split(' ').slice(0, max).join(' ')

/** Remove the instruction words; what is left is the subject and its parts. */
function stripped(request: string): string {
  let t = ` ${request
    .replace(/\bU\.?S\.?(?=\s|$|[,;:.?!])/g, 'USA')
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”"]/g, ' ')
    .replace(/[–—]/g, ' - ')
    .replace(/\?/g, '.')
    .toLowerCase()} `
  // A sentence that is ONLY an instruction about the answer ("Cite your sources.") goes whole.
  for (const re of INSTRUCTIONS) t = t.replace(re, ' ')
  return t
    .split(/(?<=[.!])\s+/)
    .map((s) => tidy(s.replace(/[.!]+$/, '')))
    .filter((s) => contentOf(s).length > 0)
    .join('. ')
}

/** "X: a, b and c" / "X, including a, b and c" / "a, b and c for X": the subject and its parts. */
function splitParts(text: string): { subject: string; facets: string[] } {
  const listOf = (s: string): string[] =>
    s
      .split(/\s*(?:,|;|\band\b|\bor\b|&|\/|\.)\s*/)
      .map((f) => contentOf(f).join(' '))
      .filter((f) => f !== '')
  const colon = text.indexOf(':')
  if (colon > 0) return { facets: listOf(text.slice(colon + 1)), subject: text.slice(0, colon) }
  const lead =
    /^(.*?)\s*(?:,|\s)\s*(?:including|covering|such as|especially|focusing on|in particular|e\.?g\.?|like)\s+(.+)$/.exec(
      text,
    )
  if (lead?.[1] !== undefined && lead[2] !== undefined && contentOf(lead[1]).length > 0) {
    return { facets: listOf(lead[2]), subject: lead[1] }
  }
  // A second sentence is a part of the first ("UK heat pumps. Costs and grants.").
  const sentences = text.split(/\.\s+/)
  if (sentences.length > 1 && sentences[0] !== undefined) {
    return { facets: listOf(sentences.slice(1).join(', ')), subject: sentences[0] }
  }
  // "prices, products and payback for home batteries": a list, then the subject after for / of / on.
  const tail = /^(.+?,.+?)\s+(?:for|of|on|about)\s+(.+)$/.exec(text)
  if (tail?.[1] !== undefined && tail[2] !== undefined) {
    return { facets: listOf(tail[1]), subject: tail[2] }
  }
  return { facets: [], subject: text }
}

/** Builds the search, and the subject a page is held to, from a person's request. */
export function researchQuery(request: string): ResearchQuery {
  const { subject: rawSubject, facets: rawFacets } = splitParts(stripped(request))
  let subject = ` ${rawSubject} `
  // The place: taken out of the subject, put first in the query.
  let place = ''
  for (const [re, name] of PLACES) {
    const hit = new RegExp(`(?:\\b(?:in|across|within|throughout|for|from)\\s+)?${re.source}`).exec(
      subject,
    )
    if (hit !== null) {
      place = name
      subject = subject.replace(hit[0], ' ')
      break
    }
  }
  if (place === '') {
    for (const [re, name] of PLACES) {
      if (rawFacets.some((f) => re.test(f))) {
        place = name
        break
      }
    }
  }
  const facets = rawFacets
    .map((f) => contentOf(PLACES.reduce((s, [re]) => s.replace(re, ' '), f)).join(' '))
    .filter((f) => f !== '')
    .slice(0, 6)

  // The main noun phrase and its qualifier: "home battery storage FOR solar"; "the price OF batteries" turns round.
  const s = tidy(subject.replace(/\s+/g, ' '))
  let main = s
  let qualifier = ''
  let joiner = 'for'
  const ofSplit = /^(.+?)\s+of\s+(.+)$/.exec(s)
  const forSplit = /^(.+?)\s+(for|with|on|about|in|to|from|using|powered by)\s+(.+)$/.exec(s)
  if (
    forSplit?.[1] !== undefined &&
    forSplit[3] !== undefined &&
    contentOf(forSplit[1]).length > 0
  ) {
    main = forSplit[1]
    joiner = forSplit[2] ?? 'for'
    qualifier = forSplit[3]
  } else if (
    ofSplit?.[1] !== undefined &&
    ofSplit[2] !== undefined &&
    contentOf(ofSplit[2]).length > 0
  ) {
    main = ofSplit[2]
    qualifier = ofSplit[1]
  }
  const mainWords = contentOf(main)
  const qualWords = contentOf(qualifier)
  // Words the person wrote in capitals stay in capitals (INNERGY, CNC), as do the usual acronyms.
  const capitals = new Set(
    (request.match(/\b[A-Z][A-Z0-9]{1,}\b/g) ?? []).map((w) => w.toLowerCase()),
  )
  const cased = (w: string): string => (capitals.has(w) || ACRONYMS.has(w) ? w.toUpperCase() : w)
  const about = tidy(
    [
      mainWords.map(cased).join(' '),
      qualWords.length > 0 ? `${joiner} ${qualWords.map(cased).join(' ')}` : '',
    ].join(' '),
  )

  const isGeneric = (w: string): boolean => GENERIC.has(w) || /^\d+$/.test(w)
  const mainSpecific = mainWords.filter((w) => !isGeneric(w))
  const qualSpecific = qualWords.filter((w) => !isGeneric(w))
  // A main phrase of generic words only ("the market FOR millwork software") is held by its qualifier instead.
  const [coreWords, qualTerms] =
    mainSpecific.length > 0
      ? [mainSpecific, qualSpecific]
      : qualSpecific.length > 0
        ? [qualSpecific, []]
        : [mainWords, []]
  const core = [...new Set(coreWords.map(stem))].filter((w) => w.length >= 2)
  const qualifiers = [...new Set(qualTerms.map(stem))].filter(
    (w) => w.length >= 2 && !core.includes(w),
  )

  const head = [place, ...mainWords.map(cased), ...qualWords.map(cased)]
    .filter((w) => w !== '')
    .join(' ')
  const facetWords = facets.flatMap((f) => f.split(' ')).map(cased)
  const query = capWords([head, ...facetWords].filter((w) => w !== '').join(' '))
  const queries =
    facets.length >= 2 && facets.length <= 3 && head !== ''
      ? facets.map((f) => capWords(`${head} ${f.split(' ').map(cased).join(' ')}`))
      : query === ''
        ? []
        : [query]
  const terms = [
    ...new Set([
      ...core,
      ...qualifiers,
      ...mainSpecific.map(stem),
      ...facets.flatMap((f) => contentOf(f)).map(stem),
    ]),
  ].filter((w) => w.length >= 3)
  return { about, core, facets, place, qualifiers, queries, query, terms }
}

/** The stems a text holds, once each. */
export function stemsOf(text: string): ReadonlySet<string> {
  return new Set(words(text).map((w) => stem(w.replace(/'s$/, ''))))
}

const holds = (have: ReadonlySet<string>, term: string): boolean => {
  if (have.has(term)) return true
  if (term.length < 5) return false
  for (const w of have) if (w.startsWith(term)) return true
  return false
}

export interface Relevance {
  readonly relevant: boolean
  /** The subject's stems the page did not hold. */
  readonly missing: readonly string[]
}

/**
 * Is this page about the subject? Its title and text must hold the main noun phrase (every core stem when there are one
 * or two, all but one when there are more) and, when the subject has a qualifier ("for solar"), at least one of its stems.
 * A subject with no terms at all holds nothing to, and says so (relevant: false).
 */
export function aboutTheSubject(
  q: Pick<ResearchQuery, 'core' | 'qualifiers'>,
  title: string,
  text: string,
): Relevance {
  if (q.core.length === 0) return { missing: [], relevant: false }
  const have = stemsOf(`${title}\n${text}`)
  const missingCore = q.core.filter((t) => !holds(have, t))
  const needCore = q.core.length <= 2 ? q.core.length : q.core.length - 1
  const coreOk = q.core.length - missingCore.length >= needCore
  const missingQual = q.qualifiers.filter((t) => !holds(have, t))
  const qualOk = q.qualifiers.length === 0 || missingQual.length < q.qualifiers.length
  return {
    missing: [...missingCore, ...(qualOk ? [] : missingQual)],
    relevant: coreOk && qualOk,
  }
}

/** A search result whose title and snippet share not one of the subject's words: plainly about something else. */
export function plainlyUnrelated(
  q: Pick<ResearchQuery, 'core' | 'qualifiers'>,
  title: string,
  snippet: string,
): boolean {
  if (q.core.length === 0) return false
  const have = stemsOf(`${title}\n${snippet}`)
  return ![...q.core, ...q.qualifiers].some((t) => holds(have, t))
}

/**
 * Is the request about UK government matters (tax, benefits, visas, law, grants, regulation)? Only then is GOV.UK's
 * own search worth asking: it searches GOV.UK alone, and answered the battery question with visas and Universal Credit.
 */
export function aboutUkGovernment(request: string): boolean {
  return /\b(?:gov\.uk|hmrc|dvla|dwp|companies house|government|govt|minister|ministry|department for|parliament|legislation|act\s+(?:19|20)\d\d|bill|statutory|law|laws|legal requirements?|regulations?|regulator|tax|taxes|vat|national insurance|universal credit|benefits?|state pension|visas?|immigration|passport|council tax|stamp duty|planning permission|building regulations|grants?|scheme|subsid(?:y|ies)|ofgem|ofsted|nhs|employment rights|minimum wage|living wage|right to work|ir35|self[- ]assessment|making tax digital|licen[cs]e|licensing|consultation|white paper|green paper)\b/i.test(
    request,
  )
}
