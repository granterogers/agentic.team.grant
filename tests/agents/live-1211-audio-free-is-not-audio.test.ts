/**
 * Live test of 11 December 2026, bug 4: "audio-free" WAS READ AS AUDIO.
 *
 * "generate a briefing doc / audio-free report" was planned as "Make audio overview": the bare `/\baudio\b/` matched
 * inside "audio-free", and equally inside "no audio" and "without audio". A word named to exclude it is not a request
 * for it. Both ways: every negated form asks for no audio; the ordinary requests still do.
 */
import { describe, expect, it } from 'vitest'
import { artifactListing, negatedAt, notebookRequest } from '../../src/agents/actions.ts'
import { readPlan } from '../../src/agents/plan.ts'

const kinds = (s: string): readonly string[] => notebookRequest(s)?.kinds ?? []

describe('live-1211 bug 4: a word named to exclude it is not a request for it', () => {
  it('the live sentence asks for a report and no audio', () => {
    const live =
      'Create a NotebookLM notebook for this project from the briefing and generate a briefing doc / audio-free report in it, then bring the result back here.'
    expect(kinds(live)).toEqual(['report'])
    const plan = readPlan(live)
    expect(plan?.steps.some((s) => s.kind === 'generate' && s.artifact === 'audio')).not.toBe(true)
  })

  for (const said of [
    'Generate an audio-free report in the notebook',
    'Make an audio free report in NotebookLM',
    'Make a report in the notebook, no audio',
    'Make a report in the notebook without audio please',
    'Generate a report in NotebookLM, not an audio overview',
    'Make a non-audio report in the notebook',
    'Create a report in the notebook rather than audio',
    'Generate a report in the notebook instead of an audio overview',
    "Create a report in our notebook, I don't want audio",
    'Make a report in the notebook, skip the podcast',
    'Make an audioless report in the notebook',
  ]) {
    it(`no audio: "${said}"`, () => {
      expect(kinds(said), said).not.toContain('audio')
      expect(kinds(said), said).toContain('report')
    })
  }

  for (const [said, want] of [
    ['Generate an audio overview in our notebook', ['audio']],
    ['Make me a podcast of the notebook', ['audio']],
    ['Make an audio version and a slide deck', ['audio', 'slides']],
    ['Not now, but later make an audio overview please', ['audio']],
    ['Create the audio for this project', ['audio']],
  ] as const) {
    it(`still audio: "${said}"`, () => {
      expect(kinds(said), said).toEqual(want)
    })
  }

  it('a listing question about audio-free things lists no audio', () => {
    expect(
      artifactListing('What audio-free reports are in the notebook?')?.kinds ?? [],
    ).not.toContain('audio')
    expect(artifactListing('Give me all the audio overviews in the notebook')?.kinds).toEqual([
      'audio',
    ])
  })

  it('negatedAt reads the company the word keeps', () => {
    const t = 'make an audio-free report'
    expect(negatedAt(t, t.indexOf('audio'), 5)).toBe(true)
    const u = 'make an audio overview'
    expect(negatedAt(u, u.indexOf('audio'), 5)).toBe(false)
    const v = 'no, make an audio overview'
    expect(negatedAt(v, v.indexOf('audio'), 5)).toBe(false)
  })
})
