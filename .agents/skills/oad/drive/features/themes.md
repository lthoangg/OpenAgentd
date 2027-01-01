# Themes in Settings → Appearance

A theme is a light and a dark set of the app's public colour tokens. The
Light / Dark / System setting picks the set; a theme never forces one.
Themes come from plugins (`contributes.themes`) and from the config
folder's `themes/*.json`. The pick is kept on this device.

## Sub-features

- Light theme and Dark theme pickers: a list with a search field, Paper
  (built in) first, then each theme that has a set for that mode, named
  "<name>, <plugin>" or "<name>, You". Typing filters by name or source; arrows
  and Enter or a click choose.
- The colours change at once, and only for the mode in use.
- Gradient wash: applies with a picked theme that has one, with no switch;
  a still gradient behind the app, unless the theme's wash says
  `"drift": true`: then it moves slowly (one 20s cycle), every panel in
  step, and stays still under Reduce motion.
- A reload keeps the theme and its wash from the first frame
  (`public/theme-init.js`).
- After a plugin update its new colours apply; a removed theme falls back to
  Paper.
- Turning a theme's plugin off falls back to Paper for the mode it was
  picked for, at once, even when it was picked since the page loaded. The
  other mode keeps its own pick; turning the plugin on again does not pick
  the theme again.

## How to get to it (user POV)

Settings → General → Appearance.

## Driving it with Playwright

- The journey writes the `harbor-themes` plugin and `themes/moss.json` into
  the sandbox's config folder.
- Colours are read from `getComputedStyle(document.documentElement)`.

## Gotchas

- None yet.
