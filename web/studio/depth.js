/*
  THE DEPTH FINISH (ADR-0104), an opt-in preview.

  Grant, 11 December 2026: *"make it really pop, look super amazing, really smooth and just really super modern ...
  beautiful drop shadows and nice glass and transparency, and almost like it was a 3D game"*.

  The whole finish is one attribute on <html>, `data-finish="depth"`, and one stylesheet, depth.css, scoped under it. Nothing
  changes for anyone until they choose it, which is the point: Grant judges it on his own screen before it becomes the look.

  How it is switched on, in the order a person would reach for it:
    - Settings > Appearance > Materials > Finish: Standard or Depth (preview);
    - `?finish=depth` on any address (`?look=depth` is accepted too; `?finish=standard` turns it off);
  and it is remembered on this device. It is a preview, so it is not sent to the office: a second device stays on the
  standard finish until it is chosen there too. Choosing it for everyone is a decision, recorded when it is made.

  index.html carries a few lines that set the attribute before the first paint, so the finish never flashes in late; this
  module is the source of truth for everything else, and owns the one behaviour CSS cannot express: the hero cards on
  the home screen lean towards the pointer. That runs only for a fine pointer that can hover, never under reduced motion,
  and writes four custom properties on one card per frame at most, so it costs nothing while the pointer is still.
*/

const KEY = 'studio.finish'
export const FINISHES = [
  { id: 'standard', name: 'Standard', note: 'The finish Team HQ has always had' },
  { id: 'depth', name: 'Depth', note: 'A preview: lit surfaces, layered shadows, glass on what floats and a new display face' },
]
const valid = (id) => FINISHES.some((f) => f.id === id)

/** What is chosen on this device. Standard when nothing is, or storage is blocked. */
export function finish() {
  try {
    const saved = localStorage.getItem(KEY)
    return valid(saved) ? saved : 'standard'
  } catch {
    return 'standard'
  }
}

/** Choose a finish, remember it on this device, and put it on the page. */
export function setFinish(id) {
  const next = valid(id) ? id : 'standard'
  try {
    if (next === 'standard') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, next)
  } catch {
    /* A private window: the choice holds for this page and is not remembered. */
  }
  put(next)
  return next
}

/* The display face is preloaded only when the finish is on, so the standard finish never downloads it. */
const FONT = '/fonts/bricolage-grotesque-latin.woff2'
function put(id) {
  const root = document.documentElement
  if (id === 'depth') {
    root.dataset.finish = 'depth'
    if (document.querySelector(`link[rel="preload"][href="${FONT}"]`) === null) {
      const l = document.createElement('link')
      l.rel = 'preload'
      l.as = 'font'
      l.type = 'font/woff2'
      l.href = FONT
      l.crossOrigin = 'anonymous'
      document.head.append(l)
    }
  } else {
    delete root.dataset.finish
  }
}

/* The address can ask for it, so a link can be sent that shows the preview. Read once, at load, and remembered. */
function fromAddress() {
  try {
    const q = new URLSearchParams(location.search)
    const asked = q.get('finish') ?? (q.get('look') === 'depth' ? 'depth' : null)
    if (asked === null) return null
    if (asked === 'off') return 'standard'
    return valid(asked) ? asked : null
  } catch {
    return null
  }
}

/*
  LEANING TOWARDS THE POINTER. The project cards on the home screen are the one place a person's hand is near a large object
  with nothing else to do, so they get the "3D" Grant asked for: a few degrees of tilt and a moving highlight, as if the card
  were a physical tile under a lamp. Not the board's modules: those are read and typed into, and a surface that moves while
  you read it is a surface you cannot read.
*/
const TILT = '.bcnoproj-card'
const MAX_DEG = 7
function tilt() {
  let mq
  try {
    mq = window.matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)')
  } catch {
    return
  }
  let card = null
  let frame = 0
  let px = 0
  let py = 0
  const settle = (el) => {
    el.style.removeProperty('--dp-rx')
    el.style.removeProperty('--dp-ry')
    el.style.removeProperty('--dp-gx')
    el.style.removeProperty('--dp-gy')
    el.removeAttribute('data-dp-lean')
  }
  const draw = () => {
    frame = 0
    if (card === null) return
    const r = card.getBoundingClientRect()
    const x = Math.min(1, Math.max(0, (px - r.left) / r.width))
    const y = Math.min(1, Math.max(0, (py - r.top) / r.height))
    card.style.setProperty('--dp-rx', `${((x - 0.5) * 2 * MAX_DEG).toFixed(2)}deg`)
    card.style.setProperty('--dp-ry', `${((0.5 - y) * 2 * MAX_DEG).toFixed(2)}deg`)
    card.style.setProperty('--dp-gx', `${(x * 100).toFixed(1)}%`)
    card.style.setProperty('--dp-gy', `${(y * 100).toFixed(1)}%`)
    // Set once: rewriting the attribute every frame re-checks the selectors that name it.
    if (!card.hasAttribute('data-dp-lean')) card.setAttribute('data-dp-lean', '')
  }
  document.addEventListener(
    'pointermove',
    (e) => {
      if (document.documentElement.dataset.finish !== 'depth' || !mq.matches) return
      const t = e.target instanceof Element ? e.target.closest(TILT) : null
      if (t !== card) {
        if (card !== null) settle(card)
        card = t
      }
      if (card === null) return
      px = e.clientX
      py = e.clientY
      if (frame === 0) frame = requestAnimationFrame(draw)
    },
    { passive: true },
  )
  document.addEventListener('pointerleave', () => {
    if (card !== null) settle(card)
    card = null
  })
}

/*
  ARRIVAL. The first paint of a session lets the surfaces rise into place once. The page redraws everything inside #root
  after every write, so an entrance keyed to the elements alone would replay on every tick of a checkbox; it is keyed to
  this attribute instead, which is taken away when the arrival is over.
*/
function arrive() {
  const root = document.documentElement
  root.setAttribute('data-finish-arrive', '')
  setTimeout(() => root.removeAttribute('data-finish-arrive'), 1600)
}

const asked = fromAddress()
put(asked === null ? finish() : setFinish(asked))
arrive()
tilt()
