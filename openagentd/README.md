# Gradient Themes for OpenAgentd 4.1+

This folder brings **VSCode Gradient Themes** to [**OpenAgentd 4.1.0+**](https://github.com/lthoangg/OpenAgentd) and its [**Plugin Marketplace**](https://marketplace.openagentd.dev) (`github.com/openagentd/plugins`) using OpenAgentd's official declarative theme & keybinding APIs (`contributes.themes`, `contributes.keybindings`, `engines.openagentd: ">=4.1.0"`, zero extra permissions).

## What's Included

| Path | Purpose |
| :--- | :--- |
| [`plugin/`](./plugin/) | Complete, sandboxed OpenAgentd Plugin API v2 bundle (`gradient-themes`) with **zero extra permissions**, shipping **36 zero-warning WCAG AA `schema_version: 1` theme JSON files** (`dev.openagentd/themes/*.json`), a lean single-screen **Gradient Studio** custom theme builder panel, `open-studio` command + shortcut (`Mod+Alt+Shift+P`), 7 focused MCP tools (including `export_theme_json`), and the `gradient-themes` Agent Skill. |
| [`marketplace/gradient-themes.json`](./marketplace/gradient-themes.json) | Marketplace entry for [`openagentd/plugins`](https://github.com/openagentd/plugins) (`marketplace/plugins/gradient-themes.json`), targeting `min_app: "4.1.0"`. |

---

## Themes Included (36 Light/Dark Themes = 72 Variants)

- **6 Core VSCode Gradient Light/Dark Pairs**: `Gradient — Classic`, `Gradient — Glacier`, `Gradient — Matcha & Pine`, `Gradient — Rose & Berry`, `Gradient — Cream & Espresso`, `Gradient — Iris & Plum`.
- **21 Curated Multi-Color Aurora Washes**: `Borealis`, `Sakura`, `Matcha Yuzu`, `Iris Dusk`, `Sunset Lagoon`, `Fjord`, `Peach Sorbet`, `Kyoto Autumn`, `Coral Reef`, `Rose Champagne`, `Glacier Aurora`, `Cafe Matcha`, `Neon Pastel`, `Desert Sun`, `Orchid`, `Tokyo Neon`, `Amalfi Citrus`, `Taro Milk Tea`, `Emerald`, `Sangria`, `Sunbeam`.
- **9 Single-Color Monochrome `Pure` Washes**: **`Pure Gray`** (graphite-to-silver neutral monochrome gradient), `Pure Cyan`, `Pure Peach`, `Pure Indigo`, `Pure Rose`, `Pure Blue`, `Pure Matcha`, `Pure Honey`, `Pure Violet`.
- Every theme JSON defines **all 42 public OpenAgentd tokens** for both `light` and `dark` plus `effects.wash` (4 RGB stops + wash strength), with **0 parser warnings** and **WCAG AA contrast (`>= 4.5:1`)** verified both raw and under the worst-case composited wash stop.

---

## Local Testing & Verification

### 1. Run unit & contrast tests

```bash
bun test openagentd/plugin/test/plugin.test.ts
```

### 2. Validate & install in OpenAgentd 4.1+

```bash
agentd plugin check ./openagentd/plugin
agentd plugin add ./openagentd/plugin
```

Then open **Settings → Appearance** in OpenAgentd 4.1.0+, select any **Gradient — …** theme for Light and/or Dark mode, and enable **Gradient wash**.
