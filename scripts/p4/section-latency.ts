/**
 * Heavy-section latency under concurrency (#406 item 3). Read-only.
 *
 *   ALLOW_PRODUCTION_CHECKS=1 npx tsx scripts/p4/section-latency.ts [rounds=8] [parallel=2]
 *
 * Signs in as the TEST office's person (the Sample Office, 205669cc) and reads `overview`, `governance`, `thinking` and
 * `activity` from hq-api, `parallel` browsers' worth at once, `rounds` times. Prints p50, p95 and max per section and
 * every status that was not 200. Nothing is written, and Grant's office is never read.
 */
import '../../src/safety/require-production-checks.ts'
import { read, secondSession } from './lib.ts'

const rounds = Number(process.argv[2] ?? 8)
const parallel = Number(process.argv[3] ?? 2)
const SECTIONS = ['overview', 'governance', 'thinking', 'activity'] as const

const token = (await secondSession()).access_token
const times: Record<string, number[]> = Object.fromEntries(SECTIONS.map((s) => [s, []]))
const bad: string[] = []

for (let r = 0; r < rounds; r++) {
  await Promise.all(
    Array.from({ length: parallel }, async () => {
      for (const s of SECTIONS) {
        const t0 = Date.now()
        const reply = await read(token, s)
        const ms = Date.now() - t0
        times[s]?.push(ms)
        if (reply.status !== 200)
          bad.push(`${s} HTTP ${String(reply.status)} after ${String(ms)} ms`)
      }
    }),
  )
}

const pct = (xs: number[], p: number): number => {
  const sorted = [...xs].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0
}
console.log(`section latency, ${String(rounds)} rounds x ${String(parallel)} at once (ms)`)
for (const s of SECTIONS) {
  const xs = times[s] ?? []
  console.log(
    `  ${s.padEnd(11)} n=${String(xs.length).padStart(3)}  p50 ${String(pct(xs, 50)).padStart(5)}  p95 ${String(pct(xs, 95)).padStart(5)}  max ${String(Math.max(...xs)).padStart(5)}`,
  )
}
console.log(
  bad.length === 0
    ? 'every read answered 200'
    : `not 200 (${String(bad.length)}):\n  ${bad.join('\n  ')}`,
)
process.exit(bad.length === 0 ? 0 : 1)
