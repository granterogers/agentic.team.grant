/*
  Platform health: the Supabase project and the Vercel account against their free tiers (ADR-0102, migration 1188).

  Grant, 11 December 2026: a "Health of the application" window, so nothing "goes topsy-turvy". It is a section of
  Settings > Usage and health, for the deployment's operator only, because the platform is the deployment's.

  The numbers come from one read, `platform_health`. Its database half is measured without any token; its API half
  (Supabase's services, disk, requests and advisors; Vercel's bandwidth, requests, function calls and builds) needs a
  token each, and where one is missing the group says so and offers the box to save it in. The levels are decided where
  the numbers are (app.platform_level, src/ops/platform-health.ts), never here: this file draws what it is told, with
  the colour, the shape and the word together, and the sentence that says what to do.

  The thresholds are drawn on every bar (orange at 70%, red at 85%), so a bar that is nearly orange looks it.
*/

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** What the page holds: idle until the tab asks, then loading, ready, or failed with the office's own words. */
export const PLATFORM = { state: 'idle', data: null, error: '', asked: 0 }

/** Asks once per open (or again when `fresh`), and calls `done` when the answer lands. Never throws. */
export async function loadPlatform(read, done, fresh = false) {
  if (PLATFORM.state === 'loading') return
  PLATFORM.state = PLATFORM.data === null ? 'loading' : PLATFORM.state
  PLATFORM.asked = Date.now()
  if (fresh) PLATFORM.refreshing = true
  try {
    const d = await read('platform_health', undefined, fresh ? { fresh: 1 } : undefined)
    if (d === null || typeof d !== 'object') throw new Error('Team HQ answered with nothing.')
    if (d.ok !== true) {
      PLATFORM.state = 'refused'
      PLATFORM.error = String(d.message ?? 'Only whoever runs this Team HQ can read the platform’s health.')
      PLATFORM.data = null
    } else {
      PLATFORM.state = 'ready'
      PLATFORM.data = d
      PLATFORM.error = ''
    }
  } catch (e) {
    PLATFORM.state = PLATFORM.data === null ? 'failed' : 'ready'
    PLATFORM.error = e instanceof Error ? e.message : String(e)
  } finally {
    PLATFORM.refreshing = false
    done()
  }
}

/** Forget the reading, so the next time the tab is drawn it asks again (after a token is saved). */
export function forgetPlatform() {
  PLATFORM.state = 'idle'
  PLATFORM.data = null
  PLATFORM.error = ''
}

// ------------------------------------------------------------------------------------------------- numbers in words

/** Decimal, because the limits are decimal (500 MB is 500,000,000 bytes) and so are both providers' dashboards. */
export function bytes(n) {
  const v = Number(n)
  if (!Number.isFinite(v)) return '?'
  if (v >= 1e9) return `${trim(v / 1e9)} GB`
  if (v >= 1e6) return `${Math.round(v / 1e6)} MB`
  if (v >= 1e3) return `${Math.round(v / 1e3)} kB`
  return `${Math.round(v)} B`
}
const trim = (x) => (x >= 100 ? String(Math.round(x)) : x >= 10 ? x.toFixed(1).replace(/\.0$/, '') : x.toFixed(2).replace(/\.?0+$/, ''))
const count = (n) => {
  const v = Number(n)
  if (!Number.isFinite(v)) return '?'
  if (v >= 1e6) return `${trim(v / 1e6)}M`
  if (v >= 1e4) return `${trim(v / 1e3)}k`
  return v.toLocaleString('en-GB')
}

/** "856 MB of 1 GB", "15 of 60", "99.7%", "3.9 GB-hours of 100": the number and its limit, in one phrase. */
export function amount(m) {
  if (m.used === null || m.used === undefined) return ''
  // A bare count with no limit ("9", "7") says nothing its sentence does not; it is left to the sentence.
  if ((m.limit === null || m.limit === undefined) && (m.unit === 'count' || m.unit === null)) return ''
  // An age is said in the sentence ("woken 1 minute ago"); "1 min ago" above it would say it twice.
  if (m.unit === 'minutes') return ''
  const unit = m.unit
  const one =
    unit === 'bytes' ? bytes : unit === 'gb_hours' ? (n) => `${trim(Number(n))} GB-hours` : unit === 'percent' ? (n) => `${Number(n).toFixed(1)}%` : unit === 'minutes' ? (n) => `${Math.round(Number(n))} min ago` : count
  if (unit === 'percent' || unit === 'minutes') return one(m.used)
  return m.limit === null || m.limit === undefined ? one(m.used) : `${one(m.used)} of ${one(m.limit)}`
}

const WORD = { green: 'OK', orange: 'Watch', red: 'Act now', unknown: 'Not known' }
const TONE = { green: 'ok', orange: 'warn', red: 'bad', unknown: 'off' }
const RANK = { unknown: 0, green: 1, orange: 2, red: 3 }
const worst = (levels) => levels.reduce((a, l) => (RANK[l] > RANK[a] ? l : a), 'unknown')

const chip = (level, text) => `<span class="st-chip ${TONE[level] ?? 'off'}">${esc(text ?? WORD[level] ?? 'Not known')}</span>`

/** "4 minutes ago", for when a reading was made. */
function ago(iso, now = Date.now()) {
  const t = Date.parse(String(iso ?? ''))
  if (!Number.isFinite(t)) return ''
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`
  const h = Math.round(m / 60)
  return `${h} hour${h === 1 ? '' : 's'} ago`
}

// ------------------------------------------------------------------------------------------------- the drawing

/** One metric: name and level, the number against its limit, a bar with the two lines on it, what it means, what to do. */
function metricRow(m, thresholds) {
  const level = m.level ?? 'unknown'
  const pct = Number(m.percent)
  const hasBar = m.percent !== null && m.percent !== undefined && Number.isFinite(pct) && m.unit !== 'percent'
  const o = Number(thresholds?.orange_percent ?? 70)
  const r = Number(thresholds?.red_percent ?? 85)
  const bar = hasBar
    ? `<div class="ph-bar" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${esc(pct)}"
          aria-label="${esc(`${m.name}: ${Math.round(pct)} percent of the limit`)}">
        <i style="width:${Math.max(Math.min(pct, 100), pct > 0 ? 1.5 : 0)}%"></i>
        <b class="ph-tick" style="left:${o}%" title="Orange from ${o}%"></b><b class="ph-tick red" style="left:${r}%" title="Red from ${r}%"></b>
      </div>`
    : ''
  const extra =
    m.key === 'storage' && Array.isArray(m.buckets) && m.buckets.length > 0
      ? `<p class="ph-parts">${m.buckets
          .slice(0, 4)
          .map((b) => `<span><b>${esc(b.bucket)}</b> ${esc(bytes(b.bytes))}</span>`)
          .join('')}</p>`
      : m.key === 'interrupted' && Number(m.used) > 0
        ? `<p class="ph-parts"><span><b>Space they hold</b> ${esc(bytes(m.bytes))}</span></p>`
        : ''
  return `<div class="ph-m" data-level="${esc(level)}" data-metric="${esc(m.key)}">
    <div class="ph-top">
      <p class="ph-name">${esc(m.name)}</p>
      <span class="ph-val">${esc(amount(m))}${hasBar ? `<span class="ph-pct">${esc(Math.round(pct))}%</span>` : ''}</span>
      ${chip(level)}
    </div>
    ${bar}
    <p class="ph-says">${esc(m.says ?? '')}</p>
    ${extra}
    ${m.fix ? `<p class="ph-fix"><strong>What to do:</strong> ${esc(m.fix)}</p>` : ''}
  </div>`
}

const SERVICE_NAME = { supabase: 'Supabase', vercel: 'Vercel' }
const TOKEN_HELP = {
  supabase: {
    label: 'Supabase access token',
    hint: 'Starts with sbp_. Make one at supabase.com/dashboard/account/tokens.',
    href: 'https://supabase.com/dashboard/account/tokens',
  },
  vercel: {
    label: 'Vercel token',
    hint: 'Make one at vercel.com/account/settings/tokens, scoped to your team.',
    href: 'https://vercel.com/account/settings/tokens',
  },
}

/*
  The box a token is pasted into. type=password so it is not shown, and told plainly not to be filled: a password manager
  filled the Slack boxes when the button was pressed and sent the database two values that were neither (1179).
*/
function tokenForm(service, replacing) {
  const h = TOKEN_HELP[service]
  return `<form class="st-form ph-token" data-platform-token="${esc(service)}" data-saidwrap autocomplete="off">
    <label class="st-field"><span>${esc(replacing ? `A new ${h.label.toLowerCase()}` : h.label)}</span>
      <input class="st-input" data-platform-token-value type="password" autocomplete="off" spellcheck="false"
        data-1p-ignore data-lpignore="true" data-bwignore data-form-type="other"
        placeholder="Paste the token" aria-label="${esc(h.label)}" required></label>
    <p class="ph-hint">${esc(h.hint)} It is stored in the vault and never shown again.</p>
    <div class="st-ctl" style="justify-content:flex-start">
      <button class="st-btn primary" type="submit">Save token</button>
      <a class="st-btn quiet" href="${esc(h.href)}" target="_blank" rel="noopener">Make one</a>
      <span class="st-said" data-said role="status" aria-live="polite"></span>
    </div>
  </form>`
}

/** One group (Supabase, Backups, Vercel) as a card: its name, its worst level, where the numbers came from, then each. */
function groupCard({ id, title, source, metrics, panel, thresholds, tail = '' }) {
  const levels = metrics.map((m) => m.level ?? 'unknown')
  const missing = panel !== undefined && (panel.state === 'missing' || panel.state === 'refused')
  const level = missing ? (panel.state === 'refused' ? 'orange' : 'unknown') : worst(levels)
  const lookAt = levels.filter((l) => l === 'orange' || l === 'red').length
  const head = `<div class="ph-head">
      <div><h4 class="ph-title">${esc(title)}</h4><p class="ph-src">${esc(source)}</p></div>
      ${chip(level, missing ? (panel.state === 'refused' ? 'Token refused' : 'Not connected') : lookAt > 0 ? `${lookAt} to look at` : WORD[level])}
    </div>`
  const notice =
    panel !== undefined && panel.state !== 'ok'
      ? `<p class="ph-notice ${panel.state === 'stale' ? 'warn' : ''}">${esc(panel.detail)}</p>`
      : ''
  const form =
    panel !== undefined && (panel.state === 'missing' || panel.state === 'refused')
      ? tokenForm(panel.source, panel.state === 'refused')
      : panel !== undefined
        ? `<details class="ph-replace"><summary>Change the ${esc(SERVICE_NAME[panel.source])} token</summary>${tokenForm(panel.source, true)}</details>`
        : ''
  return `<article class="ph-group" data-group="${esc(id)}" data-level="${esc(level)}">
    ${head}
    ${notice}
    ${metrics.length === 0 ? '' : `<div class="ph-list">${metrics.map((m) => metricRow(m, thresholds)).join('')}</div>`}
    ${tail}
    ${form}
  </article>`
}

/** The section, for whatever state the read is in. `ui` is settings-ui.js. */
export function platformSection(ui, { operator, signedIn }) {
  const title = 'Platform health'
  const lead = 'The Supabase project and the Vercel account against their free tiers. Orange from 70% of a limit, red from 85%.'
  if (!signedIn) return ui.section({ title, note: lead, body: ui.card([ui.empty('Sign in to see the platform’s health.')]) })
  if (!operator)
    return ui.section({
      title,
      body: ui.card([ui.empty('The platform’s health describes the whole Team HQ, so only whoever runs it sees it here.')]),
    })
  const again = (label) =>
    ui.button({ label, tone: 'quiet', a: { 'data-platform-refresh': true, 'aria-label': 'Measure the platform again' } })
  if (PLATFORM.state === 'idle' || PLATFORM.state === 'loading')
    return ui.section({ title, note: lead, body: ui.card([ui.empty('Measuring the platform…')]) })
  if (PLATFORM.state === 'refused')
    return ui.section({ title, body: ui.card([ui.empty(PLATFORM.error)]) })
  if (PLATFORM.state === 'failed' || PLATFORM.data === null)
    return ui.section({
      title,
      note: lead,
      action: again('Try again'),
      body: ui.card([ui.empty(`The platform could not be measured just now${PLATFORM.error ? ` (${PLATFORM.error})` : ''}.`)]),
    })

  const d = PLATFORM.data
  const thresholds = d.thresholds ?? {}
  const metrics = Array.isArray(d.metrics) ? d.metrics : []
  const panels = Array.isArray(d.panels) ? d.panels : []
  const panel = (s) => panels.find((p) => p.source === s)
  const sb = panel('supabase')
  const vc = panel('vercel')
  const dbSide = metrics.filter((m) => m.group === 'supabase')
  // Whether the project is up comes first, then the two free-tier limits, then the machinery, then the counts.
  const ORDER = ['services', 'database', 'storage', 'disk', 'connections', 'cache_hit', 'heartbeat', 'cron', 'advisors', 'api_requests']
  const at = (m) => (ORDER.includes(m.key) ? ORDER.indexOf(m.key) : ORDER.length)
  const supabaseMetrics = [...dbSide, ...(sb?.metrics ?? [])].sort((a, b) => at(a) - at(b))
  const backups = metrics.filter((m) => m.group === 'backups')
  const all = [...metrics, ...(sb?.metrics ?? []), ...(vc?.metrics ?? [])]
  const attention = all.filter((m) => m.level === 'orange' || m.level === 'red')
  const overall = worst(all.map((m) => m.level ?? 'unknown'))

  const tables = Array.isArray(d.largest_tables) ? d.largest_tables : []
  const largest =
    tables.length === 0
      ? ''
      : `<details class="ph-tables"><summary>The five largest tables</summary><ol>${tables
          .slice(0, 5)
          .map((t) => `<li><span>${esc(String(t.table ?? '').replace(/^public\./, ''))}</span><b>${esc(bytes(t.bytes))}</b></li>`)
          .join('')}</ol></details>`

  const summary = `<div class="ph-summary" data-level="${esc(overall)}">
      ${chip(overall, attention.length === 0 ? 'All within limits' : `${attention.length} to look at`)}
      <p>${
        attention.length === 0
          ? 'Nothing is near a free-tier limit and nothing needs doing.'
          : esc(
              attention
                .slice()
                .sort((a, b) => RANK[b.level] - RANK[a.level])
                .slice(0, 3)
                .map((m) => m.name)
                .join(', ') + (attention.length > 3 ? `, and ${attention.length - 3} more` : '') + '.',
            )
      }</p>
      <span class="ph-when">Measured ${esc(ago(d.measured_at))}</span>
    </div>`

  const groups = `<div class="ph-groups">
    ${groupCard({
      id: 'supabase',
      title: 'Supabase',
      source:
        sb?.state === 'ok' || sb?.state === 'stale'
          ? `Measured in the database, and from Supabase ${ago(sb.measured_at)}`
          : 'Measured in the database',
      metrics: supabaseMetrics,
      panel: sb,
      thresholds,
      tail: largest,
    })}
    ${groupCard({ id: 'backups', title: 'Backups', source: 'The nightly backup, in Supabase Storage', metrics: backups, panel: undefined, thresholds })}
    ${groupCard({
      id: 'vercel',
      title: 'Vercel',
      source: vc?.state === 'ok' || vc?.state === 'stale' ? `From Vercel ${ago(vc.measured_at)}, the last 30 days` : 'The site and its functions',
      metrics: vc?.metrics ?? [],
      panel: vc,
      thresholds,
    })}
  </div>`

  return ui.section({
    title,
    note: lead,
    action: again(PLATFORM.refreshing ? 'Measuring…' : 'Measure again'),
    id: 'platform-health',
    body: summary + groups,
  })
}

/** The keys of the Cost card's rows that Platform health now shows, so the two do not say the same thing twice. */
export const SHOWN_HERE = new Set(['supabase_db', 'supabase_storage'])
