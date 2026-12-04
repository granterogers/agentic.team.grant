/**
 * Renders the README's composed images from docs/readme/src/*.html. Local only, no network.
 *
 *   npx tsx scripts/readme/render-hero.ts
 *
 * docs/readme/hero.png            2560x1280 (device scale 2), shown at the top of the README
 * docs/readme/social-preview.png  1280x640 (scale 1), uploaded by hand in the repository's Settings > Social preview
 * docs/readme/phones.png          2560x1280, transparent, the four phone screens
 *
 * The screenshots they frame come from scripts/sample/readme-shots.ts (the Sample Office, read only).
 */
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const jobs = [
  { src: 'hero', out: 'docs/readme/hero.png', scale: 2, transparent: false },
  { src: 'hero', out: 'docs/readme/social-preview.png', scale: 1, transparent: false },
  { src: 'phones', out: 'docs/readme/phones.png', scale: 2, transparent: true },
] as const

const browser = await chromium.launch()
for (const job of jobs) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 640 },
    deviceScaleFactor: job.scale,
  })
  await page.goto(`file://${resolve(`docs/readme/src/${job.src}.html`)}`, { waitUntil: 'load' })
  await page.evaluate('document.fonts.ready')
  await page.waitForTimeout(300)
  await page.screenshot({ path: job.out, animations: 'disabled', omitBackground: job.transparent })
  await page.close()
  console.log('wrote', job.out)
}
await browser.close()
