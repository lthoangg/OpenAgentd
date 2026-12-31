# Gradient Themes for OpenAgentd

Soft 4-color and monochrome single-color gradients, **36 native OpenAgentd 4.1+ Light/Dark themes with Gradient Wash**, a live **Gradient Studio**, and custom **OpenAgentd Theme JSON export** for [OpenAgentd](https://github.com/lthoangg/OpenAgentd).

## Features

- **36 Native OpenAgentd 4.1+ Themes (`contributes.themes`)**:
  - Pick any theme directly in **Settings → Appearance** (independent Light & Dark selectors) and toggle **Gradient wash** on for the translucent 4-stop wash across the chat shell, stage, and sidebar.
  - Every theme meets **WCAG AA contrast (`>= 4.5:1`)** across all 72 light/dark variants — including `--color-text-subtle`, `--color-accent`, and syntax tokens both raw and with the Gradient Wash composited on top.
  - **6 Core VSCode Gradient Light/Dark Pairs**:
    - `Gradient — Classic` (Gradient Light / Dark)
    - `Gradient — Glacier` (Glacier Light / Dark)
    - `Gradient — Matcha & Pine` (Matcha Light / Pine Dark)
    - `Gradient — Rose & Berry` (Rose Light / Berry Dark)
    - `Gradient — Cream & Espresso` (Cream Light / Espresso Dark)
    - `Gradient — Iris & Plum` (Iris Light / Plum Dark)
  - **30 Curated & Single-Color Wash Themes**:
    - **21 Multi-Color Washes**: `Borealis`, `Sakura`, `Matcha Yuzu`, `Iris Dusk`, `Sunset Lagoon`, `Fjord`, `Peach Sorbet`, `Kyoto Autumn`, `Coral Reef`, `Rose Champagne`, `Glacier Aurora`, `Cafe Matcha`, `Neon Pastel`, `Desert Sun`, `Orchid`, `Tokyo Neon`, `Amalfi Citrus`, `Taro Milk Tea`, `Emerald`, `Sangria`, `Sunbeam`.
    - **9 Single-Color Monochrome `Pure` Washes**: **`Pure Gray`** (graphite-to-silver monochrome gradient), `Pure Cyan`, `Pure Peach`, `Pure Indigo`, `Pure Rose`, `Pure Blue`, `Pure Matcha`, `Pure Honey`, `Pure Violet`.
- **Custom Theme Builder Studio + One-Click Export**:
  - Open Studio from the Command Palette (`Gradient Themes: Open Gradient Studio`), `Mod+Alt+Shift+P`, the panel picker, or Plugin Settings.
  - Craft custom 4-stop gradients (or monochrome single-color washes), tune wash strength (`5%–100%`, mapped 1:1 to OpenAgentd's `effects.wash.strength`), toggle Light/Dark preview, and click **Copy Theme JSON** or **Copy Save Command** to save a WCAG AA `schema_version: 1` theme straight into `~/.config/openagentd/themes/<slug>.json`.
- **Zero Extra Permissions**:
  - Sandboxed Plugin API v2 bundle (`engines.openagentd: ">=4.1.0"`) requesting no network, subprocess, environment, or workspace permissions.

## Install

Requires **OpenAgentd 4.1.0+**.

```bash
agentd plugin add gradient-themes
```

Or from a local checkout:

```bash
agentd plugin add ./openagentd/plugin
```

Then open **Settings → Appearance** in OpenAgentd, choose any **Gradient — …** theme (such as **Gradient — Pure Gray** or **Gradient — Classic**) for Light and/or Dark mode, and enable **Gradient wash**.

## Keyboard Shortcut

Declared via `contributes.keybindings` and rebindable in OpenAgentd's keybinding settings (`Mod` = `⌘` on macOS, `Ctrl` on Linux/Windows):

| Action | Default Shortcut |
| :--- | :--- |
| **Open Gradient Studio** | `Mod + Alt + Shift + P` |
