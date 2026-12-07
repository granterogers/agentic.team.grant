/**
 * #427: the excludeFiles pattern keeps the static site out of the Python function bundles, never matches a runtime file,
 * fits Vercel's length limit, covers what deploy:hq uploads, and is the one vercel.json carries.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  EXCLUDE_GLOB,
  excludes,
  MAX_EXCLUDE_LENGTH,
  RUNTIME_FILES,
  uncovered,
} from '../../scripts/deploy/lib/function-exclude.ts'

/** The paths deploy:hq uploads, named as scripts/deploy/hq.ts names them: each studio file under studio/ and at the root. */
const uploadedByDeployHq = (): string[] => {
  const out = ['index.html', ...RUNTIME_FILES]
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        if (e.name !== 'raw') walk(full)
        continue
      }
      const rel = relative('web/studio', full).split('\\').join('/')
      out.push(`studio/${rel}`)
      if (rel !== 'index.html') out.push(rel)
    }
  }
  walk('web/studio')
  return out
}

describe('excludeFiles pattern (#427)', () => {
  it('fits the 256-character limit Vercel enforces', () => {
    expect(EXCLUDE_GLOB.length).toBeLessThanOrEqual(MAX_EXCLUDE_LENGTH)
  })

  it.each(RUNTIME_FILES)('never excludes the runtime file %s', (file) => {
    expect(excludes(EXCLUDE_GLOB, file)).toBe(false)
  })

  it('never excludes the function sources or the dependency directories the builder adds', () => {
    for (const p of [
      'api/zz.py',
      'scripts/notebook/act.py',
      '_vendor/httpx/__init__.py',
      'pyproject.toml',
      'uv.lock',
    ])
      expect(excludes(EXCLUDE_GLOB, p)).toBe(false)
  })

  it('excludes the studio, its root copies and each root-level asset directory', () => {
    for (const p of [
      'studio/app.js',
      'studio/bc/x.js',
      'app.js',
      'studio.css',
      'index.html',
      'bc/compose.js',
      'downloads/x.zip',
      'fonts/f.woff2',
      'vendor/v.js',
    ])
      expect(excludes(EXCLUDE_GLOB, p)).toBe(true)
  })

  it('covers every file deploy:hq uploads, except the runtime files', () => {
    // If this fails, a studio file type or directory was added that the pattern does not name. The bundle is then larger,
    // not broken: extend EXCLUDE_GLOB (under 256 characters).
    expect(uncovered(EXCLUDE_GLOB, uploadedByDeployHq())).toEqual([])
  })

  it('vercel.json carries exactly this pattern on both functions, and the reader keeps its settings', () => {
    const cfg = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
      functions: Record<string, Record<string, unknown>>
    }
    expect(Object.keys(cfg.functions).sort()).toEqual(['api/notebook-act.py', 'api/notebook.py'])
    for (const fn of Object.values(cfg.functions)) expect(fn.excludeFiles).toBe(EXCLUDE_GLOB)
    expect(cfg.functions['api/notebook.py']?.maxDuration).toBe(60)
    expect(cfg.functions['api/notebook.py']?.memory).toBe(1024)
    expect(Object.keys(cfg.functions['api/notebook-act.py'] ?? {})).toEqual(['excludeFiles'])
  })

  it('the checks can fail: a pattern that also removes scripts is caught, and an unnamed extension is reported', () => {
    const wider = `${EXCLUDE_GLOB.slice(0, -1)},scripts/**}`
    expect(excludes(wider, 'scripts/notebook/act.py')).toBe(true)
    expect(uncovered(EXCLUDE_GLOB, ['logo.svg', 'api/notebook.py'])).toEqual(['logo.svg'])
    expect(() => excludes('{**/*.js}', 'a.js')).toThrow(/unsupported/)
  })
})
