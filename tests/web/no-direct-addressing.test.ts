import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * #415 (ADR-0089): Grant only ever speaks to the chief of staff. No page sends a message addressed to one specialist, or
 * to several, and no page draws a control that would. The office's addressing parameters (say_in_project's
 * p_addressed_to, the voice function's to/also) stay for operator and harness use; this test is about the page.
 *
 * chat.send(slug, text, context, to, also) and chat.ask(slug, text, context, token, to, also, ...) still take the
 * addressing arguments (a retry re-sends what the row carries), so the property is asserted at every call site: the
 * fourth and fifth arguments of send are never given, and ask's fifth and sixth are null/undefined and []/undefined.
 */
const FILES = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? FILES(join(dir, e.name)) : e.name.endsWith('.js') ? [join(dir, e.name)] : [],
  )
/** Code with block, HTML and line comments removed, so a sentence ABOUT addressing is not addressing. */
const code = (s: string): string =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*\/\/.*$/gm, '')
const SOURCES = FILES('web/studio').map((f) => ({ f, text: code(readFileSync(f, 'utf8')) }))

/** The top-level arguments of each call to `name(`, split on commas outside brackets and strings. */
const callArgs = (c: string, name: string): string[][] => {
  const out: string[][] = []
  let at = c.indexOf(name)
  while (at !== -1) {
    let i = at + name.length
    let depth = 0
    let quote = ''
    let cur = ''
    const args: string[] = []
    for (; i < c.length; i++) {
      const ch = c[i] as string
      if (quote !== '') {
        cur += ch
        if (ch === '\\') {
          cur += c[i + 1] ?? ''
          i++
        } else if (ch === quote) quote = ''
        continue
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        quote = ch
        cur += ch
      } else if (ch === '(' || ch === '[' || ch === '{') {
        depth++
        cur += ch
      } else if (ch === ')' || ch === ']' || ch === '}') {
        if (depth === 0) break
        depth--
        cur += ch
      } else if (ch === ',' && depth === 0) {
        args.push(cur.trim())
        cur = ''
      } else cur += ch
    }
    if (cur.trim() !== '') args.push(cur.trim())
    out.push(args)
    at = c.indexOf(name, i)
  }
  return out
}

const NOBODY = new Set(['', 'null', 'undefined'])
const NOBODY_ELSE = new Set(['', 'undefined', '[]'])

describe('#415: the page never addresses a specialist directly', () => {
  it('draws no "who is this for" picker', () => {
    const found = SOURCES.filter((s) => /data-askwho|data-askalso|askWhoSays\(/.test(s.text)).map(
      (s) => s.f,
    )
    expect(found).toEqual([])
  })

  it('every chat.send names nobody', () => {
    const bad = SOURCES.flatMap((s) =>
      callArgs(s.text, 'chat.send(')
        .filter((a) => a.length > 3)
        .map((a) => `${s.f}: chat.send(${a.join(', ')})`),
    )
    expect(bad).toEqual([])
  })

  it('every chat.ask names nobody', () => {
    const calls = SOURCES.flatMap((s) => callArgs(s.text, 'chat.ask(').map((a) => ({ f: s.f, a })))
    expect(calls.length).toBeGreaterThan(0)
    const bad = calls
      .filter(({ a }) => !NOBODY.has(a[4] ?? '') || !NOBODY_ELSE.has(a[5] ?? ''))
      .map(({ f, a }) => `${f}: chat.ask(${a.join(', ')})`)
    expect(bad).toEqual([])
  })

  it('the call reader sees the arguments it is meant to (control)', () => {
    expect(callArgs("chat.send(p.slug, 'a, b', null, 'emma')", 'chat.send(')).toEqual([
      ['p.slug', "'a, b'", 'null', "'emma'"],
    ])
    expect(
      callArgs('chat.ask(s, t, x, tok(), who, [a, b], () => { f(1, 2) })', 'chat.ask(')[0]?.[5],
    ).toBe('[a, b]')
  })
})
