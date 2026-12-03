/**
 * How a local browser proof launches Chromium.
 *
 * CHROMIUM_PATH when it is set; otherwise no path at all, so the pinned Playwright picks its own browser (headless, it
 * uses the headless shell it was installed with). Eight proofs used to name a build directly
 * (`/opt/pw-browsers/chromium-1194/...`), and when the machine's full browser moved on to a newer build every one of
 * them crashed before its first assertion, while a proof that named nothing still ran.
 */
import type { LaunchOptions } from 'playwright'

export const chromiumOptions = (extra: LaunchOptions = {}): LaunchOptions => {
  const path = process.env.CHROMIUM_PATH
  return {
    args: ['--no-sandbox'],
    ...(path === undefined || path === '' ? {} : { executablePath: path }),
    ...extra,
  }
}
