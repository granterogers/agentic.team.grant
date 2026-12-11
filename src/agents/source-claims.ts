/**
 * A source is cited only when it was read (live test of 11 December 2026, bug 2).
 *
 * Asked about home battery storage in the UK, three specialists answered with bracketed sources: "(Ofgem Domestic
 * Battery Storage Report 2023)", "(Solar Trade Association … 2024)", and later "BloombergNEF" and "EnergySage". No URL, no
 * tool read, no document in the project: the turn had read nothing, and the citations were a model's idea of what a
 * well-sourced answer looks like. A citation is the strongest claim an answer makes ("this was checked, and here is
 * where"), so an invented one is worse than none - it is the record-claims failure (`record-claims.ts`) for SOURCES.
 *
 * This module is that check, and it follows the same pattern: pure, run last in code on the text the person will read,
 * so no retry of the model can put the citation back.
 *
 *   - `citedSources` finds the forms a citation takes: a bracketed source ("(Ofgem report 2023)", "[BloombergNEF, 2024]",
 *     "(source: EnergySage)"), "according to <Org>", "<Org>'s 2024 survey", "a 2023 study by <Org>", "data from <Org>".
 *   - `inventedCitations` keeps those whose name appears nowhere in what the turn actually read (the titles, addresses and
 *     text of the documents and pages it was given). A citation that matches something read passes.
 *   - `honestAboutSources` takes the invented ones out (a bracket or an "according to" is cut; a sentence built on a named
 *     report is dropped, because its figure has nothing behind it) and adds one honest sentence, once.
 *
 * Deliberately narrow about what is a citation: a bare product name in brackets, a country, a quarter or a year is not
 * one, a colleague's name is not an organisation, and a capitalised single word is an organisation only in a citation's
 * own shape. A check that fires on an honest answer is a check somebody switches off.
 */

/** The one sentence added when a citation is taken out. */
export const NOT_READ_SENTENCE =
  'I have not read a source for these figures, so I have taken out the sources I named without reading them; ask me to search the web for them and I will cite what I actually read.'

export interface CitedSource {
  /** The citation as written. */
  readonly cited: string
  /** The organisation or publication it names, as compared against what was read. */
  readonly name: string
  /** How it can be taken out: cut from the sentence, or the sentence dropped. */
  readonly form: 'bracket' | 'according' | 'named'
  /** Where it sits in the (straightened) text. */
  readonly at: number
}

export interface ReadThisTurn {
  /** The titles, addresses and text of everything the turn actually read (documents, pages, mail, cited sources). */
  readonly texts: readonly string[]
  /** People's names (colleagues, contacts): never an organisation, whatever the shape. */
  readonly people?: readonly string[]
}

const straight = (s: string): string =>
  s.replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―]/g, '-').replace(/…/g, '...')

// biome-ignore lint/complexity/noUselessStringRaw: a regular expression fragment; raw keeps its escapes
const CAP = String.raw`[A-Z][A-Za-z0-9&.\-]*`
// biome-ignore lint/complexity/noUselessStringRaw: a regular expression fragment; raw keeps its escapes
const PHRASE = String.raw`${CAP}(?:\s+(?:(?:of|for|and|the|on|in|de|&)\s+)?${CAP}){0,6}`
const DOC = String.raw`(?:report|study|survey|analysis|review|paper|white\s?paper|outlook|index|update|bulletin|briefing|factsheet|fact\s+sheet|guide|statistics|data|figures|research|estimates?|forecast|tracker|dataset|insights?|benchmark)s?`
const YEAR = String.raw`(?:19|20)\d\d`

/** Words that are capitalised and are not a source: places, months, days, quarters, units, the reader. */
const NOT_A_SOURCE = new Set(
  (
    'uk us usa eu gb england scotland wales ireland britain europe america australia canada london world ' +
    'january february march april may june july august september october november december ' +
    'jan feb mar apr jun jul aug sep sept oct nov dec monday tuesday wednesday thursday friday saturday sunday ' +
    'q1 q2 q3 q4 h1 h2 fy vat gbp usd eur kwh kw mw gw ac dc ev pv i we you it this that these those the a an ' +
    'note see also e.g eg i.e ie for example approx approximately about around circa ca est estimated typical ' +
    'average total including excluding inc excl ex per each min max'
  ).split(' '),
)

/** Common capitalised words that are part of many names and prove nothing on their own when matched. */
const TOO_COMMON = new Set(
  (
    'solar energy home homes national british global international domestic european american world the new ' +
    'battery batteries storage power electric electricity market report study survey review data research ' +
    'association institute trust council agency department office group centre center university government'
  ).split(' '),
)

/** An organisation-shaped name (as opposed to a person or an ordinary capitalised word). */
const ORG_WORD =
  /\b(?:Association|Agency|Institute|Institution|Department|Council|Authority|Commission|Office|Trust|Foundation|University|Society|Group|Ltd|Limited|Inc|Plc|LLC|Bureau|Board|Network|Centre|Center|Organi[sz]ation|Bank|Ministry|Government|Federation|Alliance|Consortium|Partnership|Times|News|Guardian|Telegraph|Journal|Review|Magazine|Research|Consulting|Analytics|Insights?)\b/

const significant = (name: string): string[] =>
  name
    .split(/\s+/)
    .map((w) => w.replace(/[.,;:'"]+$/g, ''))
    .filter((w) => /^[A-Z]/.test(w) && !NOT_A_SOURCE.has(w.toLowerCase()))

const isPerson = (name: string, people: readonly string[]): boolean => {
  const first = (name.split(/\s+/)[0] ?? '').toLowerCase()
  return people.some((p) => {
    const parts = p.toLowerCase().split(/\s+/)
    return parts[0] === first || p.toLowerCase() === name.toLowerCase()
  })
}

/** Organisation-like: CamelCase, an acronym, two or more capitalised words, or an organisation word. */
const orgLike = (name: string): boolean => {
  const words = significant(name)
  if (words.length === 0) return false
  if (words.some((w) => /[a-z][A-Z]/.test(w) || /^[A-Z]{2,}[a-z]?$/.test(w))) return true
  if (words.length >= 2) return true
  return ORG_WORD.test(name)
}

/** The name a citation is ABOUT: its capitalised words, without years, document words and the reader's own words. */
const nameOf = (raw: string): string =>
  raw
    .replace(new RegExp(`\\b${YEAR}[a-z]?\\b`, 'g'), ' ')
    .replace(new RegExp(`\\b${DOC}\\b`, 'gi'), ' ')
    .replace(
      /^(?:sources?|source:|cited|refs?|references?|see|via|per|from|data\s+from|figures\s+from)\b[:\s-]*/i,
      '',
    )
    .replace(/[,;:()[\]"]/g, ' ')
    .split(/\s+/)
    .filter((w) => /^[A-Z]/.test(w) || /^(?:of|for|and|the|on|in|de|&)$/.test(w))
    .join(' ')
    .replace(/^(?:(?:of|for|and|the|on|in|de|&)\s+)+|(?:\s+(?:of|for|and|the|on|in|de|&))+$/g, '')
    .trim()

/** Content of a bracket that a model writes when it cites something. */
const bracketCites = (c: string): boolean => {
  const content = c.trim()
  if (content.length < 3 || content.length > 140) return false
  if (
    /^(?:e\.?g\.?|i\.?e\.?|for\s+example|such\s+as|like|incl|including|approx|about|around|roughly|see\s+below|see\s+above)\b/i.test(
      content,
    )
  )
    return false
  if (
    /^(?:sources?|source:|cited|refs?|references?|via|per|data\s+from|figures\s+from)\b[:\s-]*[A-Z]/i.test(
      content,
    )
  )
    return significant(nameOf(content)).length > 0
  if (!/^[A-Z]/.test(content)) return false
  if (content.split(/\s+/).length > 12) return false
  // A product with its launch year, a price with its date: not a source.
  if (
    /\b(?:launched|released|introduced|since|from|until|by|built|founded|est\.?|model|version|v\d|edition|installed|fitted|approx|about)\b/i.test(
      content,
    )
  )
    return false
  if (significant(nameOf(content)).length === 0) return false
  const endsWithYear = new RegExp(`(?:^|[\\s,])${YEAR}[a-z]?\\s*$`).test(content)
  const endsWithDoc = new RegExp(`\\b${DOC}\\s*$`, 'i').test(content)
  return endsWithYear || endsWithDoc
}

/** Every citation in `text`, in order. */
export function citedSources(text: string, people: readonly string[] = []): readonly CitedSource[] {
  const t = straight(String(text ?? ''))
  const out: CitedSource[] = []
  const add = (c: CitedSource): void => {
    if (c.name === '' || isPerson(c.name, people)) return
    if (out.some((o) => c.at >= o.at && c.at < o.at + o.cited.length)) return
    out.push(c)
  }

  for (const m of t.matchAll(/[([]([^()[\]\n]{2,140})[)\]]/g)) {
    const content = m[1] ?? ''
    if (!bracketCites(content)) continue
    add({ cited: m[0], name: nameOf(content), form: 'bracket', at: m.index ?? 0 })
  }

  const according = new RegExp(
    `\\b[Aa]ccording\\s+to\\s+(?:the\\s+|a\\s+|an\\s+)?(${PHRASE})((?:'s)?(?:\\s+(?:${YEAR}\\s+)?(?:[A-Za-z-]+\\s+){0,3}?${DOC}\\b)?(?:\\s*\\(?${YEAR}\\)?)?)`,
    'g',
  )
  for (const m of t.matchAll(according)) {
    const name = nameOf(m[1] ?? '')
    const shaped = (m[2] ?? '').trim() !== '' || orgLike(name)
    if (!shaped || significant(name).length === 0) continue
    add({ cited: m[0], name, form: 'according', at: m.index ?? 0 })
  }

  const possessive = new RegExp(
    `\\b(${PHRASE})'s\\s+(?:(?:latest|recent|new|annual|own)\\s+)?(?:${YEAR}\\s+)?(?:[A-Za-z-]+\\s+){0,3}?${DOC}\\b`,
    'g',
  )
  for (const m of t.matchAll(possessive)) {
    const name = nameOf(m[1] ?? '')
    if (!orgLike(name)) continue
    add({ cited: m[0], name, form: 'named', at: m.index ?? 0 })
  }

  const byOrg = new RegExp(
    `\\b(?:[Aa]n?|[Tt]he|[Oo]ne)\\s+(?:${YEAR}\\s+)?(?:[a-z-]+\\s+){0,2}?${DOC}\\s+(?:by|from|published\\s+by|conducted\\s+by|commissioned\\s+by|carried\\s+out\\s+by)\\s+(?:the\\s+)?(${PHRASE})`,
    'g',
  )
  for (const m of t.matchAll(byOrg)) {
    const name = nameOf(m[1] ?? '')
    if (!orgLike(name)) continue
    add({ cited: m[0], name, form: 'named', at: m.index ?? 0 })
  }

  // "EnergySage data shows ...", "IEA figures suggest ...": the organisation as the subject of a finding.
  const orgFinds = new RegExp(
    `\\b(${PHRASE})\\s+(?:${YEAR}\\s+)?${DOC}\\s+(?:shows?|showed|suggests?|finds|found|says|said|puts|put|estimates?|indicates?|reports?|confirms?)\\b`,
    'g',
  )
  for (const m of t.matchAll(orgFinds)) {
    const name = nameOf(m[1] ?? '')
    if (!orgLike(name)) continue
    add({ cited: m[0], name, form: 'named', at: m.index ?? 0 })
  }

  const dataFrom = new RegExp(
    `\\b(?:[Dd]ata|[Ff]igures|[Ee]stimates?|[Ss]tatistics|[Nn]umbers|[Rr]esearch|[Aa]nalysis)\\s+(?:from|by|published\\s+by)\\s+(?:the\\s+)?(${PHRASE})`,
    'g',
  )
  for (const m of t.matchAll(dataFrom)) {
    const name = nameOf(m[1] ?? '')
    if (!orgLike(name)) continue
    add({ cited: m[0], name, form: 'named', at: m.index ?? 0 })
  }

  return out.sort((a, b) => a.at - b.at)
}

const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '')

/** Was this name in what the turn read? The whole name, or its first distinctive word, or as a web address. */
const wasRead = (name: string, corpus: string, squashed: string): boolean => {
  const lower = name.toLowerCase().replace(/\s+/g, ' ').trim()
  if (lower !== '' && corpus.includes(lower)) return true
  const whole = squash(name)
  if (whole.length >= 4 && squashed.includes(whole)) return true
  const first = significant(name)[0]
  if (first === undefined) return false
  const word = first.toLowerCase()
  if (word.length < 3 || TOO_COMMON.has(word)) return false
  return new RegExp(
    `(?:^|[^a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^a-z0-9]|$)`,
  ).test(corpus)
}

/** The citations that name nothing the turn read. */
export function inventedCitations(text: string, read: ReadThisTurn): readonly CitedSource[] {
  const cited = citedSources(text, read.people ?? [])
  if (cited.length === 0) return []
  const corpus = read.texts.join('\n').toLowerCase()
  const squashed = squash(corpus)
  return cited.filter((c) => !wasRead(c.name, corpus, squashed))
}

const SPLIT = /(?<=[.!?])\s+(?=["'(]?[A-Z0-9])/

/**
 * The reply as it may be sent, or null when every citation in it names something the turn read.
 *
 * A bracket or an "according to" is cut and the sentence kept (its figure is the model's, and is now not dressed as
 * a source's); a sentence built on a named report is dropped. One sentence then says what happened, once.
 */
export function honestAboutSources(reply: string, read: ReadThisTurn): string | null {
  const invented = inventedCitations(reply, read)
  if (invented.length === 0) return null
  let text = straight(reply)
  // Right to left, so earlier offsets stay true.
  const dropSentencesWith: string[] = []
  for (const c of [...invented].sort((a, b) => b.at - a.at)) {
    if (c.form === 'named') {
      dropSentencesWith.push(c.cited)
      continue
    }
    const before = text.slice(0, c.at)
    const after = text.slice(c.at + c.cited.length)
    if (c.form === 'bracket') {
      text = before.replace(/[ \t]+$/, '') + after
      continue
    }
    // "According to X, the rest" -> "The rest"; "..., according to X." -> "...."
    const atStart = /(?:^|[.!?:]\s+|\n\s*|[-*•]\s+)$/.test(before)
    if (atStart) {
      const rest = after.replace(/^\s*,?\s*/, '')
      text = before + rest.charAt(0).toUpperCase() + rest.slice(1)
    } else {
      text = before.replace(/[,\s]+$/, '') + after.replace(/^\s*,(?=\s)/, '')
    }
  }
  if (dropSentencesWith.length > 0) {
    text = text
      .split(/\n/)
      .map((line) =>
        line
          .split(SPLIT)
          .filter((s) => !dropSentencesWith.some((d) => s.includes(d)))
          .join(' '),
      )
      .join('\n')
  }
  text = text
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text.includes(NOT_READ_SENTENCE)
    ? text
    : [text, NOT_READ_SENTENCE].filter((s) => s !== '').join('\n\n')
}
