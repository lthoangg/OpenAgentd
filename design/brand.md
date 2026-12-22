# Design: brand mark

Part of the design system. [`DESIGN.md`](../DESIGN.md) holds the tokens and the map of chapters.

## Brand mark

The OpenAgentd logo is built by
`scripts/brand/brand.ts` from Schibsted Grotesk 600 and drawn inline by
`components/brand/Logo.tsx` from the generated `lib/brand/logo-data.ts`.
Never redraw it by hand; change the generator. openagentd.dev copies it from
this repository. Files and regeneration: `documents/assets/brand/README.md`.

- **The mark**: an A built from five level lines, like lines of a transcript.
  The fourth, the crossbar, is Signal Blue: the line running now. On a 64-unit
  grid the A is 52 wide and 48 high; each line is 7 high with a gap of 3.25
  and corners of 1.5. At 16px and below a second drawing (`small`) puts every
  line on 2 whole pixels with a gap of 1. Used wherever the app shows its
  mark: the boot and loading screens, the crash screen, the empty session, the
  QR codes, and Settings → About.
- **The wordmark**: "OpenAgentd" with the mark as its A, as tall as the
  capitals. For 20px and taller: the website, the README banner, videos. Below
  that its lines blur, so the mark stands beside the plain name instead, as in
  the tray popup (a 16px mark, a 14px name). Settings → About also sets the
  plain name, beside its large mark.
- **Color**: the ink is `currentColor`, set to `--color-text`; the running
  line is `--logo-signal` (`#3B82C2` light, `#7CC2F0` dark), at least 3:1 on
  the page. Both follow the theme. In one color all five lines are ink. No
  tile or shadow around the mark in the app.
- **Type**: the wordmark is outlines, so the app needs no extra font. The OS's UI
  font and JetBrains Mono stay the only UI faces; Schibsted Grotesk appears only inside
  the wordmark (and in marketing headlines outside the app).
- **Motion**: the 2.4s intro (the A's lines write in, then the letters
  outward from it) is for the website and media, never the app. In the app the boot loader writes
  the five lines in once (420ms each, 140ms apart); then, and on every other
  loading screen, only the running line pulses (`oa-mark-pulse`, opacity only,
  `glacial` 800ms alternating). With reduced motion it stays still. Everywhere
  else the mark is static.
- **Platform icons** (masters in `documents/assets/brand/icons/`, built by
  `scripts/generate_icons.py`): the cream and blue mark on an Ink tile
  (`#1C1712`), in both themes. macOS uses an 824px tile on Apple's 1024 grid
  with a hairline border; Windows a full-bleed tile with a larger mark so
  16–32px sizes stay legible; iOS a full-bleed opaque square without an alpha
  channel; Android an adaptive foreground whose A sits inside the 66dp safe
  zone on an Ink background. The macOS menu bar icon is the mark as a
  monochrome template.
