/**
 * Checking a plan's arguments against an MCP tool's input schema, in code, BEFORE he is asked (#519, ADR-0101).
 *
 * A model writes the arguments; a server wrote the schema. Neither is trusted, so this is deliberately small and
 * deliberately strict:
 *
 *   - it understands a closed subset of JSON Schema (the keywords tool servers actually use for flat inputs: `type`,
 *     `properties`, `required`, `additionalProperties`, `enum`, `const`, string and number bounds, `pattern`, `items`
 *     and array bounds) and treats the annotations (`title`, `description`, `default`, `examples`, `format`, `$schema`,
 *     `$id`, `$comment`, `readOnly`, `writeOnly`, `deprecated`) as words;
 *   - ANY other keyword (`$ref`, `oneOf`, `anyOf`, `allOf`, `not`, `if`, `patternProperties`, `dependentSchemas`, ...)
 *     makes the schema one the office cannot check, and a schema it cannot check is a call it does not offer to make:
 *     it fails closed rather than pass arguments it did not understand;
 *   - a server's `pattern` is compiled only when it is short, and only ever run against a short string, so a hostile
 *     pattern cannot hold the worker (a catastrophic regular expression needs room to backtrack);
 *   - the arguments themselves are bounded: depth, size, and plain JSON values only.
 *
 * Pure and total: the same schema and arguments always give the same answer, and nothing here throws.
 */

/** The largest arguments object a plan may send, as JSON. The question shows it whole. */
export const ARGUMENTS_MOST_BYTES = 1_500
/** The largest schema the office will read. A tool whose schema is larger is not offered to a plan. */
export const SCHEMA_MOST_BYTES = 16_000
/** How deep a schema or an argument may nest. */
const DEPTH_MOST = 6
/** A server's `pattern` is compiled only up to this length. */
const PATTERN_MOST = 200
/** And run only against strings up to this length. */
const PATTERN_INPUT_MOST = 1_000

const ANNOTATIONS: ReadonlySet<string> = new Set([
  'title',
  'description',
  'default',
  'examples',
  'format',
  '$schema',
  '$id',
  '$comment',
  'readOnly',
  'writeOnly',
  'deprecated',
])

const UNDERSTOOD: ReadonlySet<string> = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'enum',
  'const',
  'minLength',
  'maxLength',
  'pattern',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'items',
  'minItems',
  'maxItems',
  'uniqueItems',
])

const TYPES: ReadonlySet<string> = new Set([
  'object',
  'string',
  'number',
  'integer',
  'boolean',
  'array',
  'null',
])

export type SchemaVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly why: string; readonly unsupported?: true }

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

const typeOf = (v: unknown): string => {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number'
  return typeof v
}

const matchesType = (v: unknown, t: string): boolean => {
  const actual = typeOf(v)
  if (t === 'number') return actual === 'number' || actual === 'integer'
  return actual === t
}

/** Deep equality for JSON values, for `enum`, `const` and `uniqueItems`. */
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  if (typeOf(a) !== typeOf(b)) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => same(x, b[i]))
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a).sort()
    const kb = Object.keys(b).sort()
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && same(a[k], b[k]))
  }
  return false
}

/**
 * Whether the office can check against this schema at all: only understood keywords and annotations, sane types, a
 * bounded size and depth. Asked when a tool is offered to a plan and again before a call.
 */
export const schemaProblem = (schema: unknown, depth = 0): string | null => {
  if (depth === 0) {
    let size: number
    try {
      size = JSON.stringify(schema ?? {}).length
    } catch {
      return 'the input schema is not JSON'
    }
    if (size > SCHEMA_MOST_BYTES) return 'the input schema is too large to check'
    if (!isPlainObject(schema)) return 'the input schema is not an object'
    if (schema.type !== undefined && schema.type !== 'object') {
      return 'the input schema does not describe an object of arguments'
    }
  }
  if (depth > DEPTH_MOST) return 'the input schema nests too deeply to check'
  if (!isPlainObject(schema)) return 'a part of the input schema is not an object'
  for (const key of Object.keys(schema)) {
    if (ANNOTATIONS.has(key)) continue
    if (!UNDERSTOOD.has(key))
      return `the input schema uses "${key.slice(0, 40)}", which the office does not check`
  }
  const t = schema.type
  if (t !== undefined) {
    const list = Array.isArray(t) ? t : [t]
    if (list.length === 0 || list.some((x) => typeof x !== 'string' || !TYPES.has(x))) {
      return 'the input schema names a type the office does not know'
    }
  }
  if (schema.properties !== undefined) {
    if (!isPlainObject(schema.properties)) return 'the input schema’s properties are not an object'
    for (const sub of Object.values(schema.properties)) {
      const p = schemaProblem(sub, depth + 1)
      if (p !== null) return p
    }
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || schema.required.some((r) => typeof r !== 'string')) {
      return 'the input schema’s required list is not a list of names'
    }
  }
  const extra = schema.additionalProperties
  if (extra !== undefined && typeof extra !== 'boolean') {
    const p = schemaProblem(extra, depth + 1)
    if (p !== null) return p
  }
  if (schema.items !== undefined) {
    if (Array.isArray(schema.items))
      return 'the input schema uses a tuple of items, which the office does not check'
    const p = schemaProblem(schema.items, depth + 1)
    if (p !== null) return p
  }
  if (schema.enum !== undefined && !Array.isArray(schema.enum))
    return 'the input schema’s enum is not a list'
  for (const k of ['minLength', 'maxLength', 'minItems', 'maxItems'] as const) {
    const v = schema[k]
    if (v !== undefined && (typeof v !== 'number' || !Number.isInteger(v) || v < 0)) {
      return `the input schema’s ${k} is not a whole number`
    }
  }
  for (const k of [
    'minimum',
    'maximum',
    'exclusiveMinimum',
    'exclusiveMaximum',
    'multipleOf',
  ] as const) {
    const v = schema[k]
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) {
      return `the input schema’s ${k} is not a number`
    }
  }
  if (schema.multipleOf !== undefined && (schema.multipleOf as number) <= 0) {
    return 'the input schema’s multipleOf is not positive'
  }
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== 'string' || schema.pattern.length > PATTERN_MOST) {
      return 'the input schema has a pattern the office will not run'
    }
    try {
      new RegExp(schema.pattern, 'u')
    } catch {
      return 'the input schema has a pattern that is not a regular expression'
    }
  }
  return null
}

const at = (path: string): string => (path === '' ? 'the arguments' : `"${path}"`)

const check = (
  value: unknown,
  schema: Record<string, unknown>,
  path: string,
  depth: number,
): string | null => {
  if (depth > DEPTH_MOST) return `${at(path)} nest too deeply`
  const t = schema.type
  if (t !== undefined) {
    const list = (Array.isArray(t) ? t : [t]) as string[]
    if (!list.some((x) => matchesType(value, x))) {
      return `${at(path)} should be ${list.join(' or ')}, not ${typeOf(value)}`
    }
  }
  if (schema.const !== undefined && !same(value, schema.const))
    return `${at(path)} is not the one value allowed`
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => same(value, e))) {
    return `${at(path)} is not one of the values allowed`
  }
  if (typeof value === 'string') {
    const n = [...value].length
    if (typeof schema.minLength === 'number' && n < schema.minLength)
      return `${at(path)} is too short`
    if (typeof schema.maxLength === 'number' && n > schema.maxLength)
      return `${at(path)} is too long`
    if (typeof schema.pattern === 'string') {
      if (value.length > PATTERN_INPUT_MOST)
        return `${at(path)} is too long to check against its pattern`
      if (!new RegExp(schema.pattern, 'u').test(value))
        return `${at(path)} does not match its pattern`
    }
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum)
      return `${at(path)} is below its minimum`
    if (typeof schema.maximum === 'number' && value > schema.maximum)
      return `${at(path)} is above its maximum`
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) {
      return `${at(path)} is not above its minimum`
    }
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) {
      return `${at(path)} is not below its maximum`
    }
    if (typeof schema.multipleOf === 'number') {
      const q = value / schema.multipleOf
      if (Math.abs(q - Math.round(q)) > 1e-9)
        return `${at(path)} is not a multiple of ${String(schema.multipleOf)}`
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems)
      return `${at(path)} has too few items`
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems)
      return `${at(path)} has too many items`
    if (
      schema.uniqueItems === true &&
      value.some((v, i) => value.findIndex((w) => same(v, w)) !== i)
    ) {
      return `${at(path)} repeats an item`
    }
    if (isPlainObject(schema.items)) {
      for (const [i, item] of value.entries()) {
        const p = check(item, schema.items, `${path}[${String(i)}]`, depth + 1)
        if (p !== null) return p
      }
    }
  }
  if (isPlainObject(value)) {
    const props = isPlainObject(schema.properties) ? schema.properties : {}
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : []
    for (const name of required) {
      if (!Object.hasOwn(value, name))
        return `${at(path === '' ? name : `${path}.${name}`)} is required and missing`
    }
    for (const [name, v] of Object.entries(value)) {
      const where = path === '' ? name : `${path}.${name}`
      const sub = Object.hasOwn(props, name) ? props[name] : undefined
      if (isPlainObject(sub)) {
        const p = check(v, sub, where, depth + 1)
        if (p !== null) return p
        continue
      }
      const extra = schema.additionalProperties
      if (extra === false) return `${at(where)} is not an argument this tool takes`
      if (isPlainObject(extra)) {
        const p = check(v, extra, where, depth + 1)
        if (p !== null) return p
      }
    }
  }
  return null
}

/** Only JSON values: no functions, no undefined, no non-finite numbers, bounded depth. */
const plainJson = (v: unknown, depth = 0): boolean => {
  if (depth > DEPTH_MOST) return false
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true
  if (typeof v === 'number') return Number.isFinite(v)
  if (Array.isArray(v)) return v.every((x) => plainJson(x, depth + 1))
  if (isPlainObject(v)) {
    return Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null
      ? Object.values(v).every((x) => plainJson(x, depth + 1))
      : false
  }
  return false
}

/**
 * Do these arguments satisfy this schema? A schema the office cannot check answers `unsupported`, and that is a no.
 */
export const checkArguments = (args: unknown, schema: unknown): SchemaVerdict => {
  if (!isPlainObject(args))
    return { ok: false, why: 'the arguments are not an object of named values' }
  if (!plainJson(args)) return { ok: false, why: 'the arguments are not plain JSON values' }
  if (JSON.stringify(args).length > ARGUMENTS_MOST_BYTES) {
    return {
      ok: false,
      why: `the arguments are longer than the ${String(ARGUMENTS_MOST_BYTES)} characters a question can show whole`,
    }
  }
  const problem = schemaProblem(schema)
  if (problem !== null) return { ok: false, why: problem, unsupported: true }
  const wrong = check(args, schema as Record<string, unknown>, '', 0)
  return wrong === null ? { ok: true } : { ok: false, why: wrong }
}

/** The argument names a schema declares, for the planner: names only, never the server's descriptions. */
export const argumentNames = (
  schema: unknown,
): { readonly name: string; readonly required: boolean }[] => {
  if (!isPlainObject(schema) || !isPlainObject(schema.properties)) return []
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : [])
  return Object.keys(schema.properties)
    .filter((n) => /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(n))
    .slice(0, 20)
    .map((name) => ({ name, required: required.has(name) }))
}
