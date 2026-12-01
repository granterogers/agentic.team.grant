import { describe, expect, it } from 'vitest'
import { prose } from '../../web/studio/prose.js'

const render = (s: string): string => prose(s) as string

describe('a message body shows **bold** as bold, and nothing else as markup (cowork round, 1 December)', () => {
  it('turns a bolded phrase into strong text', () => {
    expect(render('Start with **the agenda** and keep it short.')).toContain(
      '<strong>the agenda</strong>',
    )
  })
  it('keeps HTML in a message as text', () => {
    const out = render('<b>not bold</b> and **bold**')
    expect(out).toContain('&lt;b&gt;not bold&lt;/b&gt;')
    expect(out).not.toContain('<b>')
    expect(out).toContain('<strong>bold</strong>')
  })
  it('leaves an unpaired asterisk as typed', () => {
    expect(render('5 * 3 = 15 and a lone ** here')).not.toContain('<strong>')
  })
  it('bolds inside a list item', () => {
    expect(render('1. **First** point\n2. Second')).toContain(
      '<li><strong>First</strong> point</li>',
    )
  })
})
