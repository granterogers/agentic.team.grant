/**
 * A rate with its margin, so nobody quotes the point estimate alone (#286).
 *
 * `verify:plan-stability` measured 1/15 and then 4/15 on an unchanged planner.
 * Either number on its own reads as a reliability figure; with its interval
 * beside it, it reads as what it is: 1/15 is anywhere from about 1% to 30%,
 * and 4/15 from about 11% to 52%. The intervals overlap widely, so the two
 * passes are consistent with one rate and neither pins it.
 *
 * The Wilson score interval rather than the textbook p ± z·√(p(1−p)/n),
 * because that one collapses to a zero-width interval at 0/n and n/n and runs
 * below zero for small counts — exactly the counts a fifteen-case corpus
 * produces. Pure and dependency-free so it can be tested without a model.
 */

/** The two-sided 95% normal quantile. */
export const Z95 = 1.959963984540054

export interface RateWithMargin {
  /** successes / trials. */
  readonly rate: number
  /** Lower bound of the interval, never below 0. */
  readonly low: number
  /** Upper bound of the interval, never above 1. */
  readonly high: number
}

/**
 * The Wilson score interval for `successes` out of `trials`.
 *
 * Null when there were no trials: a rate of nothing is not a rate, and
 * printing 0% would be the "found nothing reported as good news" this
 * repository keeps recording.
 */
export function wilson(successes: number, trials: number, z: number = Z95): RateWithMargin | null {
  if (!Number.isInteger(successes) || !Number.isInteger(trials)) {
    throw new RangeError(`wilson needs whole counts, got ${String(successes)}/${String(trials)}`)
  }
  if (trials < 0 || successes < 0 || successes > trials) {
    throw new RangeError(
      `wilson needs 0 <= successes <= trials, got ${String(successes)}/${String(trials)}`,
    )
  }
  if (trials === 0) return null
  const p = successes / trials
  const z2 = z * z
  const denominator = 1 + z2 / trials
  const centre = (p + z2 / (2 * trials)) / denominator
  const half = (z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / denominator
  // At 0/n the lower bound is exactly 0 and at n/n the upper is exactly 1; floating point lands a hair off, so say so.
  return {
    rate: p,
    low: successes === 0 ? 0 : Math.max(0, centre - half),
    high: successes === trials ? 1 : Math.min(1, centre + half),
  }
}

/** "4/75 = 5.3% (95% CI 2.1%–12.9%)": the count, the rate and the margin, never one without the others. */
export function describeRate(successes: number, trials: number): string {
  const r = wilson(successes, trials)
  if (r === null) return `${String(successes)}/${String(trials)} — no trials, no rate`
  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`
  return `${String(successes)}/${String(trials)} = ${pct(r.rate)} (95% CI ${pct(r.low)}–${pct(r.high)})`
}

/**
 * `--runs N` from an argument list: a whole number of at least 1, or the default when the flag is absent.
 * Throws on anything else, so a typo cannot quietly become one run or NaN runs.
 */
export function parseRuns(argv: readonly string[], fallback: number): number {
  const at = argv.indexOf('--runs')
  if (at === -1) return fallback
  const raw = argv[at + 1] ?? ''
  if (!/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new RangeError(`--runs needs a whole number of at least 1, got "${raw}"`)
  }
  return Number(raw)
}
