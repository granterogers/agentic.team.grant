# Can hand-written HTML and CSS make Team HQ "pop"? An assessment, 11 December 2026

Grant asked for type that pops, and for beautiful drop shadows, glass and transparency, "almost like it was a 3D game".
He also asked whether the interface technology is enough for that. This note answers that question with a working
prototype and measurements, not with an opinion. The decision is recorded in ADR-0104.

**Short answer: yes.** Every effect he described is native CSS in 2026 Chromium and Safari. The prototype is the
**Depth finish** (`data-finish="depth"`, in `web/studio/depth.css` and `web/studio/depth.js`). It is opt-in, from
Settings → Appearance → Finish or `?finish=depth`, and with the finish off no rule of it applies. It costs no build step and no
framework, and it adds one 77 KB font. What decides whether it pops is not the technology. It is composition: where light comes from, what stands
off the page, and how sparingly glass is used.

## What each technique gives, and what it costs

| Technique | Used in the prototype | Verdict |
|---|---|---|
| **Variable fonts, `opsz`, `font-feature-settings`** | Bricolage Grotesque (variable `opsz` 12–96, `wght` 200–800, OFL, 77 KB woff2, self-hosted) for display. Instrument Sans stays as the text face. Headings run at the optical size of their pixel size (`font-optical-sizing: auto`), with tight tracking at hero sizes. Counts and dates use `tabular-nums`. | **The single biggest win.** At 52px Bricolage's opsz cut has ink traps and contrast that Instrument Sans does not have, so the page has a voice. The face is preloaded only when the finish is on. |
| **Layered, tokenised elevation shadows** | `--dp-e0` to `--dp-e4`, each a contact, a key and an ambient shadow, mixed from the canvas so they are never grey on colour. `--dp-rim-in` adds a lit top edge and a shaded foot. The home tiles cast a shadow in their own project's hue. | **The essential layer.** One shadow reads as flat; three read as an object in a room. Free while nothing animates them. |
| **Materials: solid, raised, glass, well** | `--dp-raised` is a top-lit gradient face. `--dp-well` is an inset for inputs, the composer and the board canvas. `--dp-glass` is used on three floating layers only. | Naming materials is what stops this becoming "glassmorphism everywhere". |
| **`backdrop-filter` glass** | Only on the top bar (transparent at rest, turning to glass as you scroll), the command sheet, and the phone tab bar (95% opaque). | **Use sparingly, and never full-screen.** A full-screen blurred scrim made typing in the sheet stutter (18% slow frames at 4x), so the scrim is now a plain tint. A blurred bar is a *backdrop root*, so a menu nested inside it cannot be glass: the text behind collided with the menu's own text. Menus are solid raised surfaces. On phones the glass must be nearly opaque or the labels become unreadable over scrolling text. |
| **CSS 3D** (`perspective`, `preserve-3d`, tilt-on-pointer) | Home tiles lean up to 7° towards the pointer. The mark, name and link stand off the face at 34, 20 and 12px. A soft specular highlight follows the hand. Only with a fine pointer that can hover, and never with reduced motion. | **This is the "3D game" moment, and it is cheap if it is all transform and opacity.** Transitioning `box-shadow` repainted a 90px blur every frame. A short transform transition restarted every frame ran on the main thread. Both were removed, and the measurements below are after the fix. |
| **Scroll-driven animations** | `animation-timeline: scroll(root block)` turns the top bar from transparent to glass over the first 64px. | Good, and off the main thread. Firefox lacks it, so `@supports` falls back to always-glass. |
| **`@property`-animated values** | `--dp-rx` and `--dp-ry` are registered non-inherited angles, so the tilt recalculates only the card. `--dp-sheen` animates a highlight across the primary button. | Useful for one or two touches. Registered non-inherited properties are also a performance tool. |
| **Lighting** | `--dp-ambient`: a top light, a warm accent bounce at lower right and a falloff at lower left, painted inside the existing fixed texture layer (`#root.shell::before`), so it is blended once and never repainted on scroll. | **Where the light sits matters as much as what it is.** On `body` with `background-attachment: fixed` it cost 1.45 s of paint per 2.4 s of phone scroll. Painting it behind a transparent shell broke the texture's blend mode. Inside the texture layer it costs 70 ms, against 28 ms without the finish. |
| **View Transitions API** | Not in the prototype. | **The next step.** Same-document `startViewTransition` on opening a project (the tile grows into the board) would be the most game-like moment available, with no library. Recommended as a follow-up, behind the same finish. |
| **WebGL (three.js or OGL, pinned from cdn.jsdelivr)** | Not used. | **Mostly a gimmick here.** The one honest use is an ambient background behind the canvas: slow-moving light or caustics, off on `prefers-reduced-motion`, `saveData` and low battery, and paused when the tab is hidden. It would cost a GPU context and 30–150 KB of script for something the CSS ambient already does at rest. Not recommended until the CSS version has been lived with. Cards, type, shadows and glass must never move into a canvas, because that loses text selection, accessibility and the 12px type floor. |

## Measurements

Real Chromium, `scripts/verify/depth-frames.ts`, 1440×900 at 1x and 4x CPU throttling (CDP
`Emulation.setCPUThrottlingRate`) and iPhone 14 at 4x. Each run takes about 2.4 s of requestAnimationFrame intervals plus a
trace (Paint+RasterTask; UpdateLayoutTree+Layout+PrePaint). Final CSS, standard finish vs depth finish:

| Profile | Interaction | Finish | p50 | p95 | frames > 25 ms | paint+raster | style+layout |
|---|---|---|---|---|---|---|---|
| 1440 x1 | home tile tilt sweep | standard | 16.7 | 16.7 | 0.0% | 106 ms | 10 ms |
| 1440 x1 | home tile tilt sweep | depth | 16.7 | 16.8 | 0.8% | 436 ms | 96 ms |
| 1440 x4 | home tile tilt sweep | standard | 16.7 | 16.8 | 0.0% | 139 ms | 74 ms |
| 1440 x4 | home tile tilt sweep | depth | 16.7 | 16.7 | 0.0% | 633 ms | 467 ms |
| 1440 x4 | typing in the command sheet | standard | 16.7 | 33.4 | 21.9% | 352 ms | 239 ms |
| 1440 x4 | typing in the command sheet | depth | 16.7 | 33.4 | 14.1% | 233 ms | 160 ms |
| 1440 x4 | board scroll | both | 16.7 | 16.7 | 0.0% | 0 ms | 2 ms |
| phone x4 | board scroll | standard | 16.7 | 16.8 | 0.0% | 28 ms | 22 ms |
| phone x4 | board scroll | depth | 16.7 | 16.7 | 0.7% | 56–70 ms | 14 ms |
| phone x4 | typing in the command sheet | standard | 16.7 | 16.7 | 0.6% | 329 ms | 195 ms |
| phone x4 | typing in the command sheet | depth | 16.7 | 16.8 | 0.6% | 196 ms | 140 ms |

Reading it:

- The finish holds 60 fps (p50 16.7 ms) everywhere, including at 4x throttling.
- The tilt costs about four times the paint of a plain hover, all inside budget. It runs only on desktops with a
  hovering pointer.
- Sheet typing is noisy between runs (the standard finish has ranged from 4% to 22% slow frames at 4x), and the depth finish is at
  parity or better, because its scrim no longer blurs.
- The desktop board does not scroll: it is a pannable canvas, so its scroll paint is zero in both finishes.

## What the screenshots show

The before and after captures are in `.out/depth-before-*.png` and `.out/depth-after-*.png`, from `npx tsx scripts/verify/depth-shots.ts`. They cover home,
project, chat, to-dos, tile hover, menu and sheet, each at desktop and phone, light and dark, 56 in all.

- **Home** changes the most: lit hero type, tiles that lean and cast a shadow in their own colour, and light falling across the stone.
- **The project board** reads as lit modules on a recessed table, with gem-cut icons and display-face titles. It is premium rather than
  spectacular.
- **Chat and to-dos** gain raised messages and tasks, a well for the composer and a raised sheet for the record page.
  Of the three surfaces, these change the least.

## Recommendation

Stay on hand-written HTML and CSS. The platform delivers depth, glass, light and 3D at 60 fps under 4x throttling with
no build step. Keep the Depth finish opt-in until Grant has used it for a week. The next step is a View Transition from tile to board. WebGL is
justified only as an optional ambient background, off for reduced motion and low power.
