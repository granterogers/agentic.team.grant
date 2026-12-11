/**
 * Looking something up on the open web, and keeping what is useful (web research).
 *
 * ## What it does, in order
 *
 *   search  ->  read the best few results  ->  photograph the first  ->  follow a few relevant links, ONE hop  ->
 *   download at most one file the question's words appear in  ->  say what was found, with every claim cited.
 *
 * Every page that is worth keeping becomes a `documents` row (`origin = 'source'`, `connector = 'browser'`) through the
 * SAME writer `browser.gather` uses (`app.record_browser_page`), so retrieval finds it, `provenance.ts` treats it as a
 * source and a citation points at the saved row (`browser:<document_id>`). Where it came from is on the ledger row of the
 * read (`browser_actions.found_via`, migration 0930): the query and rank, or the page whose link led to it.
 *
 * ## It cannot act
 *
 * The boundary `browser-gather.ts` states holds here for the same three independent reasons, and this handler adds a
 * fourth that is about the open web rather than a signed-in site:
 *
 *   1. the adapter has no acting method (`gather` takes the verbs `read` and `shot`);
 *   2. `browser_actions.verb` has a CHECK that refuses an acting word, and the only verbs this file composes are
 *      `open`, `read`, `shot` and `download`;
 *   3. this handler never composes an acting verb, and a test reads the source to prove it;
 *   4. a followed link is filtered by `whyNotFollowed` first: an address or a link text that names an act (log out, cart,
 *      unsubscribe, a query asking the site to do something) is not followed, because a GET can act.
 *
 * Anything consequential - send, post, publish, email, contact a human, a form that matters, a purchase, a booking, an
 * upload - is not here and cannot be reached from here. It exists only as a plan step, asked about through
 * `mayAct` / `app.authorize_effect`, which is the one approval architecture. There is no second one in this file.
 *
 * ## Public pages only
 *
 * No cookie jar is presented. A site Grant signed in to is read by `browser.gather` through the session tier, one named
 * address at a time; a SEARCH has no business choosing which signed-in site to open as him.
 *
 * ## Harness jobs never reach the web
 *
 * The question would go to a search engine and the pages to a real server. A harness or fixture job (the same predicate
 * the browsing ledger reader uses, `app.harness_browsing`) is refused before anything is opened.
 */

import { mayAct } from '../agents/approval.ts'
import { howComposed } from '../agents/provenance.ts'
import type { BrowserAdapter } from '../browser/adapter.ts'
import { CloudflareBrowser } from '../browser/cloudflare.ts'
import { downloadFile } from '../browser/download.ts'
import { FetchedBrowser } from '../browser/fetched.ts'
import {
  ANSWER_BRIEF,
  type AnswerSource,
  answerRequest,
  droppedLine,
  groundAnswer,
} from '../browser/grounded.ts'
import { normalise, type PageLink, termsOf } from '../browser/links.ts'
import { aboutTheSubject, plainlyUnrelated, researchQuery } from '../browser/query.ts'
import {
  budgetFrom,
  carriesAFigure,
  chooseLinks,
  composeResearch,
  extractPassages,
  type FoundPage,
  pageSource,
  pickResults,
} from '../browser/research.ts'
import type { SearchProvider, SearchResult } from '../browser/search.ts'
import { searchProviderFor } from '../browser/search-key.ts'
import type { SqlExecutor } from '../db/executor.ts'
import { filePath, putFile } from '../files/store.ts'
import { runSteps, type Step } from '../jobs/checkpoint.ts'
import { hasFullAbilities } from '../jobs/full-abilities.ts'
import type { Handler, HandlerOutput, Job } from '../jobs/worker.ts'
import type { CompletionRequest, CompletionResult } from '../providers/router.ts'
import { hostOf } from './browser-gather.ts'

const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`
const nul = (v: string | null | undefined): string => (v == null || v === '' ? 'null' : lit(v))

const STEP_MS = 45_000
/** Read steps, fixed so the checkpoint list is static; the budget decides how many do anything. */
const READ_STEPS = 6
const FOLLOW_STEPS = 3

export interface WebResearchDeps {
  readonly db: SqlExecutor
  readonly projectRef: string
  readonly serviceKey: string
  /** Supplied by a test. In production built from the Vault, as `browser.gather` does. */
  readonly adapter?: BrowserAdapter
  readonly search?: SearchProvider
  /** Storage, injected so a test writes nowhere. */
  readonly store?: typeof putFile
  readonly download?: typeof downloadFile
  /**
   * The model that drafts the short answer from the kept passages (ADR-0107): the office's router, which ranks the free
   * and cheap models per job kind. Null (or absent) when the worker cannot think: the reply is then the passages alone,
   * and says why there is no answer.
   */
  readonly router?: { complete(request: CompletionRequest): Promise<CompletionResult> } | null
}

interface Kept {
  readonly ok: boolean
  readonly documentId?: string
  readonly url: string
  readonly title?: string
  readonly passages?: readonly string[]
  readonly links?: readonly PageLink[]
  readonly how?: 'search' | 'link' | 'download'
  readonly detail?: string
  /** Read, and found to be about something else, so not kept (ADR-0107). */
  readonly offTopic?: boolean
}

/** Searches made per run: one, or one per listed part of the ask. */
const MAX_QUERIES = 3

/** Merges several searches' results, taking from each in turn, so every listed part of the ask gets a page. */
export function interleave(
  lists: readonly (readonly SearchResult[])[],
  max: number,
): SearchResult[] {
  const out: SearchResult[] = []
  const seen = new Set<string>()
  for (let i = 0; out.length < max && lists.some((l) => i < l.length); i++) {
    for (const list of lists) {
      const r = list[i]
      if (r === undefined || out.length >= max) continue
      const key = normalise(r.url)
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ ...r, rank: out.length + 1 })
    }
  }
  return out
}

const today = (): string => new Date().toISOString().slice(0, 10)

export function webResearchHandler(deps: WebResearchDeps): Handler {
  const { db, projectRef, serviceKey } = deps
  const store = deps.store ?? putFile
  const download = deps.download ?? downloadFile
  return {
    kind: 'web.research',
    handle: async (job: Job): Promise<HandlerOutput> => {
      const base = {
        confidence: 'medium' as const,
        contradictions: null,
        evidence: 'inferred' as const,
        model: null,
        path: 'deterministic_retrieval' as const,
        sources: [`job:${job.jobId}`],
      }
      const say = (body: string, announce = true, sources: readonly string[] = base.sources) =>
        ({ ...base, announce, body, sources }) satisfies HandlerOutput

      // raw-sql[2]: keyed by the claimed job; it reads the payload and project of the job the worker holds.
      const row = (
        await db.execute(
          `select pinned_config, project_id::text as project,
                  app.harness_browsing(job_id, project_id) as harness
             from public.jobs where job_id = ${lit(job.jobId)}::uuid`,
        )
      ).rows[0] as
        | { pinned_config?: Record<string, unknown>; project?: string; harness?: boolean }
        | undefined
      const config = row?.pinned_config ?? {}
      const projectId = row?.project ?? null
      const question = String(config.question ?? '')
        .replace(/\s+/g, ' ')
        .trim()

      if (question === '') return say('I was asked to look something up and not told what.')
      // Containment BEFORE anything leaves the building. A harness job's question must never reach a search engine.
      // 1192 (ADR-0105): the TEST office's own work is not contained while the owner's switch is on (office checked in
      // code too, src/jobs/full-abilities.ts); every other office's harness work still is.
      if (
        row === undefined ||
        (row.harness !== false && !(await hasFullAbilities(db, job.jobId)))
      ) {
        return say(
          'contained: this work did not come from a production door, so I have not searched or opened anything.',
          false,
        )
      }
      if (projectId === null) {
        return say('I can only research on behalf of a dashboard project, and this job has none.')
      }

      /*
        THE DIAL. Reading the web is not consequential, so nothing here asks anybody; but "Observe" means the office does
        not act, even internally, and saving pages as project documents is acting. The policy is the one architecture
        (app.authorize_effect through mayAct), asked for the tool this job IS (web.read). Anything but a plain yes stops
        before the first search, and an unreadable answer is not a yes.
      */
      const policy = await mayAct(db, {
        audience: 'office',
        jobAskedFor: job.jobId,
        projectId,
        tool: 'web.read',
      })
      if (policy.verdict !== 'proceed') {
        return say(
          'Autonomy for this project does not let me read the web yet, so I have not searched or opened anything and saved nothing. ' +
            'Raise it above Observe in Settings and ask again.',
        )
      }

      const budget = jsonOf(
        (
          await db.execute(
            `select app.browser_budget(app.job_office(${lit(job.jobId)}::uuid)) as r`,
          )
        ).rows[0]?.r,
      ) as { exhausted?: boolean }
      if (budget.exhausted === true) {
        return say(
          "I have used today's free browser-minutes, so I have not searched or opened anything. " +
            'They reset at midnight UTC, and nothing has been charged.',
        )
      }

      /*
        WHAT TO SEARCH FOR, AND WHAT A PAGE MUST BE ABOUT (ADR-0107; live run of 11 December 2026). The whole request was
        sent as the query and GOV.UK answered a question about home batteries with visas and Universal Credit, all four kept
        and cited. The search is now built from the request's subject and parts, and a page is kept only when it is about
        that subject.
      */
      const rq = researchQuery(question)
      if (rq.queries.length === 0 || rq.core.length === 0) {
        return say(
          'I could not tell what to look up in that request, so I have not searched anything or kept anything. ' +
            'Say what it is about, for example "research UK home battery prices".',
        )
      }
      const limits = budgetFrom(config)
      const terms = rq.terms.length > 0 ? rq.terms : termsOf(question)
      const adapter = deps.adapter ?? (await runtimeFor(db))
      const provider = deps.search ?? (await searchProviderFor(db, question))
      const wantShot = config.screenshot !== false
      const wantsFigures =
        /\b(?:price|cost|fee|rate|payback|saving|tariff|percent|how much|budget|value|size|capacity)/i.test(
          `${question} ${rq.facets.join(' ')}`,
        )

      const note = async (
        verb: 'open' | 'read' | 'shot' | 'download',
        url: string,
        ok: boolean,
        detail: string,
        shotPath: string | null,
        ms: number,
        via: Record<string, unknown> | null,
      ): Promise<void> => {
        await db.execute(`
          select app.browser_note_via(app.job_office(${lit(job.jobId)}::uuid), null::uuid,
                                      ${lit(job.jobId)}::uuid, ${lit(verb)}, ${lit(url)}, ${String(ok)},
                                      ${lit(detail)}, ${nul(shotPath)},
                                      ${String(Math.max(0, Math.round(ms)))},
                                      ${via === null ? 'null' : `${lit(JSON.stringify(via))}::jsonb`})`)
      }

      const spent = async (): Promise<boolean> =>
        (
          jsonOf(
            (
              await db.execute(
                `select app.browser_budget(app.job_office(${lit(job.jobId)}::uuid)) as r`,
              )
            ).rows[0]?.r,
          ) as { exhausted?: boolean }
        ).exhausted === true

      const keptOf = (o: Record<string, unknown> | undefined): Kept | null =>
        o !== undefined && o.ok === true ? (o as unknown as Kept) : null
      const allKept = (done: Readonly<Record<string, Record<string, unknown>>>): Kept[] =>
        Object.entries(done)
          .filter(([k]) => k.startsWith('read-') || k.startsWith('follow-'))
          .map(([, v]) => keptOf(v))
          .filter((k): k is Kept => k !== null)
      const offTopicOf = (done: Readonly<Record<string, Record<string, unknown>>>): number =>
        Object.entries(done).filter(
          ([k, v]) => (k.startsWith('read-') || k.startsWith('follow-')) && v.offTopic === true,
        ).length

      /** Read one page, keep it as a project source when it is about the subject, and say how it was reached. */
      const readAndKeep = async (
        url: string,
        how: 'search' | 'link',
        via: Record<string, unknown>,
      ): Promise<Kept> => {
        const got = await adapter.gather({ timeoutMs: STEP_MS, url, verbs: ['read'] })
        const text = (got.text ?? '').slice(0, 200_000)
        const title = (got.title ?? '') || hostOf(url) || url
        // RELEVANCE before anything is kept or cited: the page's title and text must hold the subject's key terms.
        const fit = got.ok && text.trim() !== '' ? aboutTheSubject(rq, title, text) : null
        await note(
          'read',
          url,
          got.ok,
          fit !== null && !fit.relevant
            ? `read; not about ${rq.about.slice(0, 120)} (it does not mention ${fit.missing.slice(0, 3).join(', ')}), so not kept`
            : got.detail,
          null,
          got.ms,
          via,
        )
        if (!got.ok || text.trim() === '') {
          return { detail: got.ok ? 'the page had no words on it' : got.detail, ok: false, url }
        }
        if (fit !== null && !fit.relevant) {
          return {
            detail: 'not about the subject',
            offTopic: true,
            ok: false,
            title: title.slice(0, 300),
            url,
          }
        }
        const kept = jsonOf(
          (
            await db.execute(`
              select app.record_browser_page(app.job_office(${lit(job.jobId)}::uuid),
                                             ${lit(projectId)}::uuid, ${lit(url)},
                                             ${lit(title.slice(0, 300))}, ${lit(text)},
                                             ${lit(job.jobId)}::uuid) as r`)
          ).rows[0]?.r,
        ) as { document_id?: string; error?: string }
        if (kept.document_id === undefined) {
          return { detail: kept.error ?? 'it could not be kept', ok: false, url }
        }
        return {
          documentId: kept.document_id,
          how,
          // Links are offered, not followed here; the follow steps decide, under the filter and the budget.
          links: (got.links ?? []).slice(0, 60),
          ok: true,
          // Four passages of up to 400 characters: what the answer is drafted from and held to; two are shown.
          passages: extractPassages(text, terms, 4, 400, wantsFigures ? carriesAFigure : undefined),
          title,
          url,
        }
      }

      const steps: Step[] = [
        {
          effect: 'external',
          name: 'search',
          run: async () => {
            // One search, or one per listed part of the ask (at most three), never the request as written.
            const queries = rq.queries.slice(0, MAX_QUERIES)
            const answered: {
              provider: string
              results: readonly SearchResult[]
              note?: string
            }[] = []
            let firstFailure: string | null = null
            for (const q of queries) {
              const found = await provider.search(q, 8)
              await note(
                'open',
                found.ok ? (found.url ?? provider.urlFor(q)) : provider.urlFor(q),
                found.ok,
                found.ok
                  ? `search: ${String(found.results.length)} result(s)${found.note === undefined ? '' : `; ${found.note}`}`
                  : `search: ${found.detail}`,
                null,
                0,
                { how: 'search', provider: found.provider, query: q.slice(0, 300) },
              )
              if (found.ok) {
                answered.push({
                  provider: found.provider,
                  results: found.results,
                  ...(found.note === undefined ? {} : { note: found.note }),
                })
              } else firstFailure ??= found.detail
            }
            if (answered.length === 0) {
              return { outcome: { detail: firstFailure ?? 'no search was made', ok: false } }
            }
            const merged = interleave(
              answered.map((a) => a.results),
              24,
            )
            // A result whose title and snippet share not one of the subject's words is not worth a read.
            const unrelated = merged.filter((r) => plainlyUnrelated(rq, r.title, r.snippet))
            const results = merged
              .filter((r) => !unrelated.includes(r))
              .map((r, i) => ({ ...r, rank: i + 1 }))
            const providers = [...new Set(answered.map((a) => a.provider))]
            const fallback = answered.find((a) => a.note !== undefined)?.note
            return {
              effectRef: `${providers.join('+')}:search`,
              outcome: {
                ...(fallback === undefined ? {} : { note: fallback }),
                ok: true,
                providers,
                queries,
                results: results.map((r) => ({
                  rank: r.rank,
                  snippet: r.snippet.slice(0, 200),
                  title: r.title,
                  url: r.url,
                })),
                unrelated: unrelated.length,
              },
            }
          },
        },
      ]

      for (let i = 0; i < READ_STEPS; i++) {
        steps.push({
          effect: 'external',
          name: `read-${String(i)}`,
          run: async (done) => {
            const search = done.search
            // A page read and found to be about something else frees its place for the next result, within the steps.
            if (
              search?.ok !== true ||
              i >= Math.min(limits.results + offTopicOf(done), READ_STEPS)
            ) {
              return { outcome: { ok: false } }
            }
            if (allKept(done).length >= limits.pages) return { outcome: { ok: false } }
            if (await spent()) return { outcome: { detail: 'out of browser-minutes', ok: false } }
            const results = (search.results ?? []) as {
              rank: number
              snippet: string
              title: string
              url: string
            }[]
            const picks = pickResults(results, READ_STEPS)
            const pick = picks[i]
            if (pick === undefined) return { outcome: { ok: false } }
            const got = await readAndKeep(pick.url, 'search', {
              how: 'search',
              query: rq.query.slice(0, 300),
              rank: pick.rank,
            })
            return { effectRef: `read:${pick.url}`, outcome: { ...got } }
          },
        })
      }

      steps.push({
        effect: 'external',
        name: 'shot',
        run: async (done) => {
          const first = allKept(done)[0]
          if (!wantShot || first === undefined) return { outcome: { skipped: true } }
          const got = await adapter.gather({ timeoutMs: STEP_MS, url: first.url, verbs: ['shot'] })
          if (got.shot === null) {
            await note('shot', first.url, false, got.detail, null, got.ms, null)
            return { outcome: { ok: false } }
          }
          const path = filePath(projectId, 'browser', `${job.jobId}-research`, 'png')
          const kept = await store(projectRef, serviceKey, path, got.shot, 'image/png')
          await note(
            'shot',
            first.url,
            kept.ok,
            kept.error ?? 'photographed',
            kept.ok ? path : null,
            got.ms,
            null,
          )
          return kept.ok
            ? { effectRef: path, outcome: { ok: true, path } }
            : { outcome: { ok: false } }
        },
      })

      for (let i = 0; i < FOLLOW_STEPS; i++) {
        steps.push({
          effect: 'external',
          name: `follow-${String(i)}`,
          run: async (done) => {
            if (i >= limits.follow) return { outcome: { ok: false } }
            const read = allKept(done)
            if (read.length >= limits.pages) return { outcome: { ok: false } }
            if (await spent()) return { outcome: { detail: 'out of browser-minutes', ok: false } }
            // ONE hop: only pages reached from the search results offer links; a followed page's own links are never taken.
            const origin = read.filter((k) => k.how === 'search')
            const tried = new Set<string>(
              Object.entries(done)
                .filter(([k]) => k.startsWith('read-') || k.startsWith('follow-'))
                .map(([, v]) => (typeof v.url === 'string' ? normalise(v.url) : ''))
                .filter((u) => u !== ''),
            )
            const downloadsMade = Object.values(done).filter(
              (v) => v.how === 'download' && v.ok === true,
            ).length
            const choices = chooseLinks(
              origin.map((k) => ({ links: k.links ?? [], url: k.url })),
              terms,
              6,
              tried,
            ).filter((c) => c.how === 'read' || downloadsMade < limits.downloads)
            const next = choices[0]
            if (next === undefined) return { outcome: { ok: false } }

            const via = { depth: 1, from: next.from, how: 'link' }
            if (next.how === 'download') {
              const got = await download(next.link.url)
              if (!got.ok) {
                await note('download', next.link.url, false, got.detail, null, got.ms, via)
                return { outcome: { detail: got.detail, ok: false, url: next.link.url } }
              }
              const path = filePath(projectId, 'browser', `${job.jobId}-${String(i)}`, got.ext)
              const stored = await store(projectRef, serviceKey, path, got.bytes, got.mime)
              if (!stored.ok) {
                await note(
                  'download',
                  next.link.url,
                  false,
                  stored.error ?? 'could not store it',
                  null,
                  got.ms,
                  via,
                )
                return {
                  outcome: {
                    detail: stored.error ?? 'could not store it',
                    ok: false,
                    url: next.link.url,
                  },
                }
              }
              const title = next.link.text || next.link.url.split('/').pop() || 'Downloaded file'
              const kept = jsonOf(
                (
                  await db.execute(`
                    select app.record_web_file(app.job_office(${lit(job.jobId)}::uuid),
                                               ${lit(projectId)}::uuid, ${lit(next.link.url)},
                                               ${lit(title.slice(0, 300))}, ${lit(path)}, ${lit(got.mime)},
                                               ${String(got.bytes.byteLength)}, ${lit(job.jobId)}::uuid) as r`)
                ).rows[0]?.r,
              ) as { document_id?: string; error?: string }
              await note(
                'download',
                next.link.url,
                kept.document_id !== undefined,
                kept.error ?? `${got.mime}, ${String(got.bytes.byteLength)} bytes`,
                null,
                got.ms,
                via,
              )
              return kept.document_id === undefined
                ? {
                    outcome: {
                      detail: kept.error ?? 'it could not be kept',
                      ok: false,
                      url: next.link.url,
                    },
                  }
                : {
                    effectRef: path,
                    outcome: {
                      documentId: kept.document_id,
                      how: 'download',
                      ok: true,
                      passages: [],
                      title,
                      url: next.link.url,
                    },
                  }
            }
            const got = await readAndKeep(next.link.url, 'link', via)
            // A followed page's links are dropped: the hop budget is one, by construction.
            return { effectRef: `read:${next.link.url}`, outcome: { ...got, links: [] } }
          },
        })
      }

      const run = await runSteps(db, job.jobId, 'web.research@1', steps, job)

      if (run.kind === 'paused') {
        return {
          ...base,
          announce: false,
          body: `I stopped part way through researching that, at "${run.at}": ${run.pause.detail} ${run.pause.resumeWhen}`,
        }
      }
      const outcomes = run.outcomes as Readonly<Record<string, Record<string, unknown>>>
      const kept = allKept(outcomes)
      const found: FoundPage[] = kept.map((k) => ({
        documentId: String(k.documentId),
        how: k.how ?? 'search',
        passages: k.passages ?? [],
        retrievedOn: today(),
        title: String(k.title ?? k.url),
        url: k.url,
      }))

      const notes: string[] = []
      const search = outcomes.search
      const offTopicRead = offTopicOf(outcomes)
      const offTopicResults = search?.ok === true ? Number(search.unrelated ?? 0) : 0
      if (search?.ok !== true) {
        notes.push(
          `The search itself did not work (${String(search?.detail ?? 'no reason given')}).`,
        )
      } else if (found.length === 0 && offTopicRead + offTopicResults === 0) {
        notes.push(
          ((search.results as unknown[] | undefined) ?? []).length === 0
            ? 'The search found nothing for it.'
            : 'None of the pages it found could be read.',
        )
      }
      if (run.kind === 'stopped') notes.push(`You asked me to stop, at "${run.at}".`)
      const shot = outcomes.shot
      if (wantShot && found.length > 0 && shot?.ok !== true && shot?.skipped !== true) {
        notes.push('No screenshot was possible on this runtime.')
      }
      /*
        B2-13, kept true for every provider (ADR-0107): when the first provider did not answer, the owner is told which
        did, and what its results can cover. The note is the chain's own, naming each provider asked and why it did not
        answer, so it cannot say GOV.UK when Wikipedia answered.
      */
      const sourcedFrom =
        search?.ok === true && typeof search.note === 'string' ? search.note : undefined

      /*
        AN ANSWER, GROUNDED (ADR-0107). A model drafts a short answer from the kept passages only; every sentence must
        cite a kept page by number, every figure in it must be in a passage of the page it cites, and it may name no
        source the run did not read (ADR-0106). A sentence that fails is removed, not sent. No model, or a model that
        fails: the passages alone, and the reply says so.
      */
      const sources: AnswerSource[] = found.map((p, i) => ({
        n: i + 1,
        passages: p.passages,
        title: p.title,
        url: p.url,
      }))
      let answer: readonly string[] = []
      let dropped = ''
      let noAnswer: string | undefined
      let model: string | null = null
      const router = deps.router ?? null
      if (found.length > 0 && sources.some((s) => s.passages.length > 0)) {
        if (router === null) {
          noAnswer =
            'no model is available to this office right now, so the passages are all there is'
        } else {
          const completion = await router
            .complete({
              correlationId: job.correlationId,
              jobId: job.jobId,
              maxTokens: 700,
              messages: [
                { content: ANSWER_BRIEF, role: 'system' },
                { content: answerRequest(question, rq.facets, sources), role: 'user' },
              ],
            })
            .catch(() => null)
          if (completion === null) {
            noAnswer = 'the model that writes it did not answer, so the passages are all there is'
          } else {
            model = completion.model
            const held = groundAnswer(completion.content, sources)
            answer = held.sentences
            dropped = droppedLine(held.dropped)
            if (answer.length === 0) {
              noAnswer =
                held.dropped.length > 0
                  ? 'nothing I drafted could be held to the pages I read'
                  : 'the pages I kept do not answer it directly'
            }
          }
        }
      } else if (found.length > 0) {
        noAnswer = 'none of the pages I kept had a passage that answers it directly'
      }

      const body = composeResearch({
        about: rq.about,
        answer,
        dropped,
        notes,
        offTopicRead,
        offTopicResults,
        pages: found,
        question,
        ...(noAnswer === undefined ? {} : { noAnswer }),
        ...(sourcedFrom === undefined ? {} : { sourcedFrom }),
      })
      return {
        ...base,
        announce: true,
        body,
        model,
        // A model drafted the answer, even when every sentence of it was taken out: never a determinism claim then.
        path: model === null ? await howComposed(db, job.jobId) : 'inference',
        sources: [`job:${job.jobId}`, ...found.map(pageSource)],
      }
    },
  }
}
function jsonOf(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as Record<string, unknown>
    } catch {
      return {}
    }
  }
  return (raw as Record<string, unknown>) ?? {}
}

/** The configured runtime, else the one that needs nothing - the same ladder `browser.gather` uses. */
async function runtimeFor(db: SqlExecutor): Promise<BrowserAdapter> {
  const row = (
    await db.execute(`
      select (select decrypted_secret from vault.decrypted_secrets
               where name = 'browser.cloudflare_account') as account,
             (select decrypted_secret from vault.decrypted_secrets
               where name = 'browser.cloudflare_token') as token`)
  ).rows[0] as { account?: string | null; token?: string | null } | undefined
  const account = (row?.account ?? '').trim()
  const token = (row?.token ?? '').trim()
  if (account === '' || token === '') return new FetchedBrowser()
  return new CloudflareBrowser({ accountId: account, apiToken: token })
}
