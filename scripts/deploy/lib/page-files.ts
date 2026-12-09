/**
 * The file set a Team HQ page deployment uploads, defined ONCE (#427).
 *
 * `deploy:hq` and `deploy:hq-page` used to build this set by hand, each with its own walk ("the SAME file set with the same
 * rules", said the second one's header), which is how two copies drift. The fingerprint that decides whether a redeploy can
 * be skipped must be computed over exactly what would be uploaded, so both scripts upload what this module collects, and
 * `tests/deploy/page-fingerprint.test.ts` fails if either grows a list of its own again.
 *
 * Every file is read as BYTES. `deploy:hq` used to read text files as UTF-8 and re-encode them, with a list of binary
 * extensions read raw; a file whose extension was missing from that list arrived corrupted (`.webp`, `.zip` and `.wav` each
 * did once). The digest upload takes bytes, so there is nothing to decode and no list to forget.
 */
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

/** [path in the deployment, path in the repository]. `index.html` comes from the studio folder, see `collectPageFiles`. */
export const FIXED_PAGE_FILES: readonly (readonly [string, string])[] = [
  ['api/notebook.py', 'api/notebook.py'],
  ['api/notebook-act.py', 'api/notebook-act.py'],
  ['scripts/notebook/act.py', 'scripts/notebook/act.py'],
  ['requirements.txt', 'requirements.txt'],
  ['vercel.json', 'vercel.json'],
]

export const STUDIO_ROOT = 'web/studio'

/** `textures/raw/`: source photographs that exist only to be re-tuned (gitignored, 14 MB); never uploaded. */
export const SKIP_DIRS: ReadonlySet<string> = new Set(['raw'])

export interface UploadFile {
  file: string
  sha: string
  size: number
}

export interface CollectOptions {
  /** The repository root the fixed files are read from. */
  repoRoot?: string
  /** The studio folder. A staged tree (live bytes plus one change, `deploy:hq-page -- --root=`) is named here. */
  studioRoot?: string
}

/**
 * Every file a page deployment uploads, keyed by its path in the deployment. Each studio file goes up twice (under `studio/`
 * and at the root, because the page is served at `/` and `index.html` asks for `./app.js`), except `index.html`, which is
 * served at the root once and under `studio/` once.
 */
export async function collectPageFiles(options: CollectOptions = {}): Promise<Map<string, Buffer>> {
  const repoRoot = options.repoRoot ?? '.'
  const studioRoot = options.studioRoot ?? join(repoRoot, STUDIO_ROOT)
  const files = new Map<string, Buffer>()
  files.set('index.html', await readFile(join(studioRoot, 'index.html')))
  for (const [name, path] of FIXED_PAGE_FILES) files.set(name, await readFile(join(repoRoot, path)))
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(full)
        continue
      }
      const rel = relative(studioRoot, full).split('\\').join('/')
      const body = await readFile(full)
      files.set(`studio/${rel}`, body)
      if (rel !== 'index.html') files.set(rel, body)
    }
  }
  await walk(studioRoot)
  return files
}

export const sha1 = (b: Buffer): string => createHash('sha1').update(b).digest('hex')

/** The shape Vercel's deployment API takes: path, content digest, size. Sorted so order never matters. */
export function toUploadList(files: ReadonlyMap<string, Buffer>): UploadFile[] {
  return [...files]
    .map(([file, body]) => ({ file, sha: sha1(body), size: body.length }))
    .sort((a, b) => a.file.localeCompare(b.file))
}

/**
 * Was `web/studio/config.js` generated from THIS version? It is gitignored and written by `npm run config:site` (which both
 * npm scripts run first), and it carries `window.HQ_VERSION`. A missing or stale one means the fingerprint was taken before
 * `config:site` ran, so the comparison would be against the wrong inputs: the skip is then refused.
 */
export function configIsCurrent(files: ReadonlyMap<string, Buffer>, version: string): boolean {
  const config = files.get('config.js')
  if (config === undefined || version === '') return false
  return config.toString('utf8').includes(`window.HQ_VERSION || '${version}'`)
}
