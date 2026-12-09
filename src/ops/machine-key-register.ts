/**
 * The register of who holds the machine key, held against the code (#512).
 *
 * `docs/ops/machine-key-holders.json` names every holder of `hq.api_token`: the functions that compare it, the scripts that
 * read it from the vault, the page that may still keep a pasted copy on a device, and the people and chats it was sent to.
 * No value, ever. A rotation is only as safe as that list is complete, so this derives the code holders FROM THE CODE and
 * compares: a file that reads the key and is not in the register fails, and a register entry naming a file that no longer
 * reads it fails too (a stale register is as misleading as a short one).
 *
 * What counts as reading the key is listed once, in READS, each with the shape it matches. Scanned: scripts/, src/,
 * supabase/functions/ and web/. Not scanned, and why: scripts/isolated/ (local-replica proofs hold stand-in keys they make
 * up, never the real one), this file (its controls quote the shapes), tests/ (hermetic), docs/ and migrations/ (they name
 * the vault row, they do not read it).
 *
 * The judgement is pure: it is handed the files. `scripts/check-machine-key.ts` and `tests/gateway/machine-key-register.test.ts`
 * hand it the repository (readTree); the controls below hand it a made-up tree, so "clean" cannot mean "the scan matched
 * nothing".
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const REGISTER_FILE = 'docs/ops/machine-key-holders.json'
export const SCANNED_ROOTS = ['scripts/', 'src/', 'supabase/functions/', 'web/'] as const
export const NOT_SCANNED = [
  'scripts/isolated/',
  // This file: its controls quote the shapes it looks for, in a made-up tree.
  'src/ops/machine-key-register.ts',
] as const
export const SCANNED_EXTENSIONS = ['.ts', '.js', '.html', '.sh'] as const

/**
 * Every way a file can hold the key, with the shape that finds it. `under` limits a shape to part of the tree: the page's
 * device copy is a holder in web/ (the product), while the browser suites in scripts/ that set the same storage key put a
 * stand-in string there; a suite that puts the REAL key in a browser read it from the vault first, and is found by that.
 */
export const READS: readonly {
  readonly how: string
  readonly re: RegExp
  readonly under?: string
}[] = [
  { how: 'reads the vault row hq.api_token', re: /name\s*=\s*'hq\.api_token'/ },
  {
    how: 'reads the function secret HQ_API_TOKEN (or the previous key) from its environment',
    re: /Deno\.env\.get\(\s*'HQ_API_TOKEN(?:_PREVIOUS(?:_UNTIL)?)?'\s*\)|readMachineKeys\(/,
  },
  { how: 'reads HQ_API_TOKEN from a process environment', re: /process\.env\.HQ_API_TOKEN\b/ },
  { how: "keeps a device's pasted copy (localStorage hq.token)", re: /'hq\.token'/, under: 'web/' },
  {
    how: 'is handed the key by the verify helper officeKey()',
    re: /\bofficeKey\(\s*[a-zA-Z_]/,
  },
  {
    how: 'writes the function secret HQ_API_TOKEN',
    re: /name:\s*(?:'HQ_API_TOKEN'|MACHINE_KEY_SECRETS\.current)/,
  },
  { how: 'reads and replaces the vault row (the rotation)', re: /MACHINE_KEY_VAULT\.current/ },
]

export interface Holder {
  readonly id: string
  readonly holder: string
  readonly kind: 'function' | 'script' | 'device' | 'message' | 'store'
  readonly paths: readonly string[]
  readonly reads: string
  readonly afterRotation: string
}

export interface Register {
  readonly holders: readonly Holder[]
}

/** The scanned files of a checkout, read from disk (dependency folders and build output skipped). */
export const readTree = (root: string): Map<string, string> => {
  const out = new Map<string, string>()
  const walk = (dir: string): void => {
    const abs = join(root, dir)
    if (!existsSync(abs)) return
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) walk(rel)
      else if (e.isFile() && scanned(rel)) out.set(rel, readFileSync(join(root, rel), 'utf8'))
    }
  }
  for (const r of SCANNED_ROOTS) walk(r.replace(/\/$/, ''))
  return out
}

/** The register as committed. */
export const readRegister = (root: string): Register =>
  JSON.parse(readFileSync(join(root, REGISTER_FILE), 'utf8')) as Register

export const scanned = (path: string): boolean =>
  SCANNED_ROOTS.some((r) => path.startsWith(r)) &&
  !NOT_SCANNED.some((r) => path.startsWith(r)) &&
  SCANNED_EXTENSIONS.some((e) => path.endsWith(e))

/** Each scanned file that holds the key, with how. */
export const findHolders = (files: ReadonlyMap<string, string>): Map<string, string[]> => {
  const out = new Map<string, string[]>()
  for (const [path, text] of files) {
    if (!scanned(path)) continue
    const hows = READS.filter(
      (r) => (r.under === undefined || path.startsWith(r.under)) && r.re.test(text),
    ).map((r) => r.how)
    if (hows.length > 0) out.set(path, hows)
  }
  return out
}

/** What is wrong with the register against what the code holds. Empty means it is complete and current. */
export const registerProblems = (
  found: ReadonlyMap<string, readonly string[]>,
  register: Register,
): string[] => {
  const out: string[] = []
  const listed = new Map<string, string>()
  const ids = new Set<string>()
  for (const h of register.holders) {
    if (ids.has(h.id)) out.push(`holder id ${h.id} is listed twice`)
    ids.add(h.id)
    if (h.holder.trim() === '' || h.reads.trim() === '' || h.afterRotation.trim().length < 12)
      out.push(
        `holder ${h.id} does not say who it is, how it holds the key and what it does after a rotation`,
      )
    if ((h.kind === 'function' || h.kind === 'script') && h.paths.length === 0)
      out.push(`holder ${h.id} is code and names no file`)
    for (const p of h.paths) {
      if (listed.has(p)) out.push(`${p} is listed under ${listed.get(p) ?? ''} and ${h.id}`)
      listed.set(p, h.id)
    }
  }
  for (const [path, hows] of found)
    if (!listed.has(path)) out.push(`${path} ${hows.join('; ')}, and is not in the register`)
  for (const [path, id] of listed)
    if (scanned(path) && !found.has(path))
      out.push(`${path} (under ${id}) no longer holds the key - a stale register entry; remove it`)
  return out
}

/** The detector shown able to fail: an unlisted reader, a stale entry, and a clean pair, over a made-up tree. */
export const registerControls = (): { name: string; ok: boolean; detail: string }[] => {
  const files = new Map<string, string>([
    [
      'scripts/verify/a.ts',
      "select decrypted_secret from vault.decrypted_secrets where name = 'hq.api_token'",
    ],
    ['supabase/functions/b/index.ts', "const T = Deno.env.get('HQ_API_TOKEN') ?? ''"],
    ['scripts/isolated/c.ts', "where name = 'hq.api_token'"],
    ['scripts/verify/d.ts', 'const nothing = 1'],
  ])
  const found = findHolders(files)
  const holder = (id: string, paths: string[]): Holder => ({
    id,
    holder: id,
    kind: 'script',
    paths,
    reads: 'the vault',
    afterRotation: 'reads the new key on its next run',
  })
  const short = registerProblems(found, { holders: [holder('a', ['scripts/verify/a.ts'])] })
  const stale = registerProblems(found, {
    holders: [
      holder('a', ['scripts/verify/a.ts', 'supabase/functions/b/index.ts', 'scripts/verify/d.ts']),
    ],
  })
  const clean = registerProblems(found, {
    holders: [holder('a', ['scripts/verify/a.ts', 'supabase/functions/b/index.ts'])],
  })
  return [
    {
      name: 'the scan finds a vault reader and a function reader, and skips the replica proofs',
      ok:
        found.size === 2 && found.has('scripts/verify/a.ts') && !found.has('scripts/isolated/c.ts'),
      detail: [...found.keys()].join(', '),
    },
    {
      name: 'a reader missing from the register is refused',
      ok: short.some((p) => p.startsWith('supabase/functions/b/index.ts')),
      detail: short[0] ?? 'nothing raised',
    },
    {
      name: 'a register entry for a file that no longer reads the key is refused',
      ok: stale.some((p) => p.startsWith('scripts/verify/d.ts')),
      detail: stale[0] ?? 'nothing raised',
    },
    {
      name: 'a complete register is accepted',
      ok: clean.length === 0,
      detail: clean.join('; ') || 'clean',
    },
  ]
}
