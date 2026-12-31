---
name: gradient-themes
description: Browse 36 native OpenAgentd 4.1+ light/dark Gradient themes (including Pure Gray) or craft and export custom WCAG AA 4-stop theme JSON files for ~/.config/openagentd/themes/.
---

# Gradient Themes for OpenAgentd

This plugin ships **36 native OpenAgentd 4.1+ themes** directly in **Settings → Appearance** (6 core VSCode Gradient light/dark pairs + 30 curated & single-color washes, including **Pure Gray**, each with WCAG AA `light` and `dark` tokens plus `effects.wash`). Remind the user they can pick any theme in **Settings → Appearance** and turn on **Gradient wash** there.

To craft a custom 4-stop theme JSON, open **Gradient Studio** (`Gradient Themes: Open Gradient Studio` / `Mod+Alt+Shift+P`) or call the `mcp` tool with `server: "gradient-themes"`:

- `get_state` — inspect the current theme builder state (4-stop colors, base Light/Dark pair, wash strength, syntax mode, suggested install path, and all 31 presets).
- `set_palette` — load a preset by name (e.g. `Pure Gray`, `Sakura`, `Borealis`, `Gradient Classic`) or pass 4 custom hex colors via `colors: "#52525B #71717A #A1A1AA #D4D4D8"`.
- `roll_palette` — roll a random preset (`curated`), procedural harmonious mix (`procedural`), or `auto`.
- `rotate_corners` — rotate the 4 gradient stops clockwise (or `reverse: true` for counter-clockwise).
- `set_theme` — choose the base Light/Dark token pair (`gradient-classic`, `glacier`, `matcha-pine`, `rose-berry`, `cream-espresso`, `iris-plum`) and optional `syntaxMode` (`"semantic"` or `"palette"`).
- `set_intensity` — set wash strength (`0.05` to `1.0`, mapped 1:1 to `effects.wash.strength`) or toggle `enabled`.
- `export_theme_json` — export a WCAG AA OpenAgentd 4.1+ `schema_version: 1` theme JSON ready to save to `~/.config/openagentd/themes/<slug>.json` and pick in **Settings → Appearance** (restart OpenAgentd if newly created).
