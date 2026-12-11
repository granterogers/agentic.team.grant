# ADR-0104: depth is a CSS finish on Team HQ, opt-in, with a self-hosted display face

- Status: accepted (prototype), 11 December 2026
- Builds on: ADR-0002 and ADR-0011 (no framework, no bundler, no build step), ADR-0051 (`web/studio` is the product)
- Assessment and measurements: `docs/design/ui-depth-assessment-2026-12-11.md`
- Code: `web/studio/depth.css`, `web/studio/depth.js`, `web/studio/index.html` (stylesheet and a pre-paint script),
  `web/studio/app.js` (Settings → Appearance → Finish), `web/studio/fonts/bricolage-grotesque-latin.woff2`
  (with `OFL-bricolage-grotesque.txt` and an entry in `LICENCE.txt`)
- Verification: `scripts/verify/depth-shots.ts` (before and after captures), `scripts/verify/depth-frames.ts`
  (frame times at 1x and 4x CPU throttling), `UI_FINISH=depth npm run verify:ui` (the floors with the finish on)

## Context

Grant asked for type that pops, and for layered shadows, glass and transparency that feel "almost like a 3D game". He
also asked whether hand-written HTML and CSS is enough technology for that. Changing the stack would reverse ADR-0002 and
ADR-0011, and those ADRs say such a change needs evidence, not preference.

## Decision

1. **Stay on hand-written HTML and CSS.** Variable fonts with optical sizing, layered elevation shadows, `backdrop-filter`,
   CSS 3D transforms, scroll-driven animations and `@property` deliver the look at 60 fps, including at 4x CPU
   throttling (the assessment has the table). No framework, bundler or build step is added. WebGL is not used. If it is
   ever added, it may only be an ambient background, off for reduced motion and low power. Cards, text and controls are
   never drawn into a canvas.
2. **The look is a finish, and it is opt-in.** The finish is `data-finish="depth"` on `<html>`, chosen per device from
   Settings → Appearance → Finish, or with `?finish=depth` (alias `?look=depth`; `?finish=standard` clears it). It is
   stored in `localStorage` as `studio.finish` and is not synced to the office. The names `data-look`, `data-glass` and
   `data-depth` already belong to `appearance.js`, so they are not reused. With the finish off, none of it applies: every rule in `depth.css` is scoped under `:root[data-finish='depth'][data-experience='basecamp']`.
3. **The finish is built from tokens.** It defines elevation (`--dp-e0` to `--dp-e4` and the rim `--dp-rim-in`);
   materials (raised, well and glass); lighting (`--dp-ambient`); motion (`--dp-ease`, `--dp-spring`); and the type
   scale (`--dp-t-*`, `--dp-track-*`). Each is set for light and dark, and also for an unset scheme under
   `prefers-color-scheme`.
4. **Glass is used only on what floats over content.** That means the top bar (turning to glass on scroll), the command sheet and the phone tab bar.
   Menus are solid, because the top bar's blur makes it the backdrop root for anything nested in it. A full-screen scrim is never
   blurred. `glass: off` and `prefers-reduced-transparency` make all of it solid.
5. **Everything that moves is a transform or an opacity.** Hover shadows and highlights are pseudo-element layers that fade in,
   and the tilt writes registered, non-inherited angles once per frame. Under `prefers-reduced-motion` the finish has no tilt, arrival
   or transition.
6. **The display face is self-hosted.** It is Bricolage Grotesque (variable `opsz` 12–96, `wght` 200–800), under the SIL OFL 1.1,
   in a 77 KB woff2 taken from `@fontsource-variable/bricolage-grotesque@5.2.10`. It is preloaded only when the finish is on. Webfonts from
   Google do not load in the build sandbox, and a self-hosted face is the same in every capture as in production.

## Rejected

- **A framework or WebGL scene for the interface.** It would need a build step or a large runtime, and it gains nothing CSS cannot
  already do. A canvas also loses text selection and accessibility.
- **Glass on every card.** That is the generic-AI look the visual standard rules out, and it cost readability wherever text sat behind text.
- **Making the finish the default now.** The record pages (chat, to-dos) changed least, and Grant should judge the look on his
  own office first.

## What would reverse it

- Grant uses the finish and prefers it. It then becomes the default: the attribute is set unless he chooses Standard, and this ADR
  is superseded.
- A measured interaction drops below 60 fps on a real phone. The effect responsible is then removed from the finish, not
  patched around.
