/**
 * OpenAgentd Marketplace Plugin — Gradient Themes
 *
 * Ships 36 native WCAG AA light/dark OpenAgentd 4.1+ themes (`dev.openagentd/themes/*.json`)
 * plus a lightweight Custom Theme Builder Studio to craft 4-stop gradients and export
 * ready-to-install `schema_version: 1` OpenAgentd theme JSON files.
 */

import { bundle, defineTool, fs, log, ui, type CommandContext, type Json, type Plugin } from "openagentd";
import {
  CURATED_PALETTES,
  generateProceduralPalette,
  normalizePaletteName,
  normalizeStops,
  parseFourHexStops,
  randInt,
  rgbToHex,
  type PaletteDef,
  type RgbTuple,
} from "./palettes.ts";
import {
  BUILTIN_THEMES,
  buildAllShippedThemeFiles,
  buildOpenAgentdThemeFile,
  findThemeByIdOrLabel,
  slugifyThemeId,
} from "./themes.ts";

export interface GradientState {
  themeId: string;
  overlayEnabled: boolean;
  paletteName: string;
  stops: [RgbTuple, RgbTuple, RgbTuple, RgbTuple];
  intensity: number;
  syntaxMode: "semantic" | "palette";
}

export const BASE_PAIRS: ReadonlyArray<{
  id: string;
  label: string;
  light: string;
  dark: string;
}> = [
  { id: "gradient-classic", label: "Classic", light: "gradient-light", dark: "gradient-dark" },
  { id: "glacier", label: "Glacier", light: "glacier-light", dark: "glacier-dark" },
  { id: "matcha-pine", label: "Matcha & Pine", light: "matcha-light", dark: "pine-dark" },
  { id: "rose-berry", label: "Rose & Berry", light: "rose-light", dark: "berry-dark" },
  { id: "cream-espresso", label: "Cream & Espresso", light: "cream-light", dark: "espresso-dark" },
  { id: "iris-plum", label: "Iris & Plum", light: "iris-light", dark: "plum-dark" },
];

const PAIR_LOOKUP: Record<string, { light: string; dark: string; pairId: string }> = {
  native: { light: "gradient-light", dark: "gradient-dark", pairId: "gradient-classic" },
  "gradient-classic": { light: "gradient-light", dark: "gradient-dark", pairId: "gradient-classic" },
  "gradient-light": { light: "gradient-light", dark: "gradient-dark", pairId: "gradient-classic" },
  "gradient-dark": { light: "gradient-light", dark: "gradient-dark", pairId: "gradient-classic" },
  glacier: { light: "glacier-light", dark: "glacier-dark", pairId: "glacier" },
  "glacier-light": { light: "glacier-light", dark: "glacier-dark", pairId: "glacier" },
  "glacier-dark": { light: "glacier-light", dark: "glacier-dark", pairId: "glacier" },
  "matcha-pine": { light: "matcha-light", dark: "pine-dark", pairId: "matcha-pine" },
  "matcha-light": { light: "matcha-light", dark: "pine-dark", pairId: "matcha-pine" },
  "pine-dark": { light: "matcha-light", dark: "pine-dark", pairId: "matcha-pine" },
  "rose-berry": { light: "rose-light", dark: "berry-dark", pairId: "rose-berry" },
  "rose-light": { light: "rose-light", dark: "berry-dark", pairId: "rose-berry" },
  "berry-dark": { light: "rose-light", dark: "berry-dark", pairId: "rose-berry" },
  "cream-espresso": { light: "cream-light", dark: "espresso-dark", pairId: "cream-espresso" },
  "cream-light": { light: "cream-light", dark: "espresso-dark", pairId: "cream-espresso" },
  "espresso-dark": { light: "cream-light", dark: "espresso-dark", pairId: "cream-espresso" },
  "iris-plum": { light: "iris-light", dark: "plum-dark", pairId: "iris-plum" },
  "iris-light": { light: "iris-light", dark: "plum-dark", pairId: "iris-plum" },
  "plum-dark": { light: "iris-light", dark: "plum-dark", pairId: "iris-plum" },
};

const SHIPPED_THEME_COUNT = buildAllShippedThemeFiles().length;

export function createDefaultState(): GradientState {
  const classic = CURATED_PALETTES[0];
  return {
    themeId: "gradient-classic",
    overlayEnabled: true,
    paletteName: classic.name,
    stops: classic.stops.map((s) => [...s] as RgbTuple) as [RgbTuple, RgbTuple, RgbTuple, RgbTuple],
    intensity: 0.85,
    syntaxMode: "semantic",
  };
}

function clampIntensity(val: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0.85;
  return Math.max(0.05, Math.min(1.0, Math.round(n * 20) / 20));
}

function resolvePair(themeId: string): { light: string; dark: string; pairId: string } {
  return PAIR_LOOKUP[themeId] ?? PAIR_LOOKUP["gradient-classic"];
}

function stateFilePath(): string | null {
  if (!bundle?.dataDir) return null;
  return `${bundle.dataDir}/state.json`;
}

function mergeLoadedState(raw: unknown): GradientState {
  const base = createDefaultState();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const r = raw as Record<string, unknown>;

  if (typeof r.themeId === "string" && PAIR_LOOKUP[r.themeId]) {
    base.themeId = PAIR_LOOKUP[r.themeId].pairId;
  }
  if (typeof r.overlayEnabled === "boolean") base.overlayEnabled = r.overlayEnabled;
  if (typeof r.paletteName === "string" && r.paletteName.trim()) {
    base.paletteName = normalizePaletteName(r.paletteName.trim());
  }
  const stops = normalizeStops(r.stops);
  if (stops) base.stops = stops;
  if (r.intensity !== undefined) base.intensity = clampIntensity(Number(r.intensity));
  if (r.syntaxMode === "semantic" || r.syntaxMode === "palette") base.syntaxMode = r.syntaxMode;

  return base;
}

function loadState(): GradientState {
  const file = stateFilePath();
  if (!file) return createDefaultState();
  try {
    const text = fs.readText(file);
    if (!text) return createDefaultState();
    return mergeLoadedState(JSON.parse(text));
  } catch (err) {
    log.warn("gradient-themes: failed to read state.json, using defaults", String(err));
    return createDefaultState();
  }
}

function saveState(state: GradientState): void {
  const file = stateFilePath();
  if (!file) return;
  try {
    if (bundle?.dataDir) fs.mkdir(bundle.dataDir);
    fs.writeText(file, JSON.stringify(state, null, 2));
  } catch (err) {
    log.warn("gradient-themes: failed to persist state.json", String(err));
  }
}

export function exportOpenAgentdThemeJson(state: GradientState, customName?: string): string {
  const pair = resolvePair(state.themeId);
  const name =
    customName && customName.trim()
      ? customName.trim()
      : `Gradient — ${state.paletteName}`;
  const themeFile = buildOpenAgentdThemeFile({
    name,
    lightBaseId: pair.light,
    darkBaseId: pair.dark,
    stops: state.stops,
    intensity: state.intensity,
    overlayEnabled: state.overlayEnabled,
    syntaxMode: state.syntaxMode,
  });
  return JSON.stringify(themeFile, null, 2);
}

export function buildSnapshot(state: GradientState): Json {
  const pair = resolvePair(state.themeId);
  const lightSpec = BUILTIN_THEMES.find((t) => t.id === pair.light) ?? BUILTIN_THEMES[1];
  const darkSpec = BUILTIN_THEMES.find((t) => t.id === pair.dark) ?? BUILTIN_THEMES[2];
  const exportName = `Gradient — ${state.paletteName}`.slice(0, 60);
  const slug = slugifyThemeId(exportName) || "custom-gradient";

  return {
    shippedThemeCount: SHIPPED_THEME_COUNT,
    exportMeta: {
      name: exportName,
      slug,
      installPath: `~/.config/openagentd/themes/${slug}.json`,
    },
    state: state as unknown as Json,
    basePairs: BASE_PAIRS as unknown as Json,
    previewTokens: {
      light: lightSpec.tokens,
      dark: darkSpec.tokens,
    },
    palettes: CURATED_PALETTES.map((p) => ({
      name: p.name,
      stops: p.stops,
      hexes: p.stops.map(rgbToHex),
      category: p.category ?? "curated",
    })),
  };
}

let currentState: GradientState = loadState();

function syncStudio(state: GradientState): void {
  saveState(state);
  const snapshot = buildSnapshot(state);
  try {
    ui.emit("studio", "state", snapshot);
    ui.emit("studio-page", "state", snapshot);
  } catch (err) {
    log.debug("gradient-themes: ui.emit skipped", String(err));
  }
}

function rollNextPalette(state: GradientState, mode: "auto" | "curated" | "procedural"): PaletteDef {
  const useCurated = mode === "curated" ? true : mode === "procedural" ? false : Math.random() < 0.72;
  if (useCurated) {
    const candidates = CURATED_PALETTES.filter((p) => p.name !== state.paletteName);
    const pool = candidates.length > 0 ? candidates : CURATED_PALETTES;
    return pool[randInt(0, pool.length - 1)];
  }
  return generateProceduralPalette();
}

syncStudio(currentState);

function jsonResult(data: unknown): string {
  return JSON.stringify(data);
}

const plugin: Plugin = {
  tools: [
    defineTool({
      name: "get_state",
      description: "Read the current Gradient Studio builder state (active 4-stop palette, base light/dark pair, wash strength, syntax mode, export path, and all 31 curated/monochrome presets).",
      readOnly: true,
      input: { type: "object", properties: {} },
      run() {
        return jsonResult(buildSnapshot(currentState));
      },
    }),

    defineTool({
      name: "set_palette",
      description: "Load a preset palette by name (e.g. 'Pure Gray', 'Sakura', 'Borealis') or 4 custom hex colors / RGB stops into the theme builder.",
      input: {
        type: "object",
        properties: {
          name: { type: "string", description: "Preset name or label for a custom 4-stop mix." },
          colors: { type: "string", description: "Optional 4 hex colors separated by spaces or commas, e.g. '#52525B #71717A #A1A1AA #D4D4D8'." },
          stops: { type: "array", description: "Optional array of 4 RGB tuples [[r,g,b], ...] or 4 hex strings." },
        },
      },
      run(args: Record<string, unknown>) {
        let stops = normalizeStops(args.stops);
        if (!stops && typeof args.colors === "string") {
          stops = parseFourHexStops(args.colors);
        }
        let name = typeof args.name === "string" ? normalizePaletteName(args.name.trim()) : "";

        if (!stops) {
          if (!name) throw new Error("Provide a palette 'name', 4 hex 'colors', or 4 'stops'.");
          const found =
            CURATED_PALETTES.find((p) => p.name.toLowerCase() === name.toLowerCase()) ??
            CURATED_PALETTES.find((p) => p.name.toLowerCase().includes(name.toLowerCase()));
          if (!found) {
            throw new Error(`Unknown palette "${name}". Call get_state to see available palettes.`);
          }
          name = found.name;
          stops = found.stops;
        } else if (!name) {
          name = "Custom Mix";
        }

        currentState.overlayEnabled = true;
        currentState.paletteName = name;
        currentState.stops = stops.map((s) => [...s] as RgbTuple) as [RgbTuple, RgbTuple, RgbTuple, RgbTuple];
        syncStudio(currentState);
        return jsonResult(buildSnapshot(currentState));
      },
    }),

    defineTool({
      name: "roll_palette",
      description: "Roll a random 4-color palette (curated preset or procedural harmonious mix) into the theme builder.",
      input: {
        type: "object",
        properties: {
          mode: {
            type: "string",
            description: "Roll mode: 'auto', 'curated', or 'procedural'.",
            enum: ["auto", "curated", "procedural"],
          },
        },
      },
      run(args: Record<string, unknown>) {
        const mode = args.mode === "curated" || args.mode === "procedural" ? args.mode : "auto";
        const next = rollNextPalette(currentState, mode);
        currentState.overlayEnabled = true;
        currentState.paletteName = next.name;
        currentState.stops = next.stops.map((s) => [...s] as RgbTuple) as [RgbTuple, RgbTuple, RgbTuple, RgbTuple];
        syncStudio(currentState);
        return jsonResult(buildSnapshot(currentState));
      },
    }),

    defineTool({
      name: "rotate_corners",
      description: "Rotate the 4 gradient stops clockwise or counter-clockwise.",
      input: {
        type: "object",
        properties: {
          reverse: { type: "boolean", description: "Set true to rotate counter-clockwise." },
        },
      },
      run(args: Record<string, unknown>) {
        const [a, b, c, d] = currentState.stops;
        currentState.stops = args.reverse ? [d, a, b, c] : [b, c, d, a];
        syncStudio(currentState);
        return jsonResult(buildSnapshot(currentState));
      },
    }),

    defineTool({
      name: "set_theme",
      description: "Pick the base Light/Dark token pair ('gradient-classic', 'glacier', 'matcha-pine', 'rose-berry', 'cream-espresso', 'iris-plum') and optional syntax coloring mode ('semantic' | 'palette') for exported theme JSON.",
      input: {
        type: "object",
        properties: {
          theme: { type: "string", description: "Base theme pair id or built-in theme name (e.g. 'glacier', 'matcha-pine', 'glacier-dark')." },
          syntaxMode: { type: "string", description: "Code syntax coloring mode: 'semantic' or 'palette'.", enum: ["semantic", "palette"] },
        },
      },
      run(args: Record<string, unknown>) {
        if (typeof args.theme === "string" && args.theme.trim()) {
          const q = args.theme.trim().toLowerCase();
          if (PAIR_LOOKUP[q]) {
            currentState.themeId = PAIR_LOOKUP[q].pairId;
          } else {
            const found = findThemeByIdOrLabel(q);
            if (!found) {
              throw new Error(`Unknown base theme "${args.theme}". Valid pairs: ${BASE_PAIRS.map((p) => p.id).join(", ")}`);
            }
            currentState.themeId = resolvePair(found.id).pairId;
          }
        }
        if (args.syntaxMode === "semantic" || args.syntaxMode === "palette") {
          currentState.syntaxMode = args.syntaxMode;
        }
        syncStudio(currentState);
        return jsonResult(buildSnapshot(currentState));
      },
    }),

    defineTool({
      name: "set_intensity",
      description: "Set OpenAgentd wash strength from 0.05 (5%) to 1.0 (100%, host maximum), or toggle effects.wash on/off.",
      input: {
        type: "object",
        properties: {
          intensity: { type: "number", description: "Wash strength between 0.05 and 1.0 (maps 1:1 to effects.wash.strength)." },
          enabled: { type: "boolean", description: "Optional boolean to include or omit effects.wash in exported JSON." },
        },
      },
      run(args: Record<string, unknown>) {
        if (typeof args.intensity === "number") {
          currentState.intensity = clampIntensity(args.intensity);
        }
        if (typeof args.enabled === "boolean") {
          currentState.overlayEnabled = args.enabled;
        }
        syncStudio(currentState);
        return jsonResult(buildSnapshot(currentState));
      },
    }),

    defineTool({
      name: "export_theme_json",
      description: "Export the current Studio configuration as an official WCAG AA OpenAgentd 4.1+ theme file (schema_version: 1 with light/dark tokens and effects.wash). Save the returned JSON to ~/.config/openagentd/themes/<slug>.json, then pick it in Settings → Appearance (restart OpenAgentd if the file was just created).",
      readOnly: true,
      input: {
        type: "object",
        properties: {
          name: { type: "string", description: "Optional display name for the exported OpenAgentd theme (max 60 characters)." },
        },
      },
      run(args: Record<string, unknown>) {
        const name = typeof args.name === "string" ? args.name : undefined;
        return exportOpenAgentdThemeJson(currentState, name);
      },
    }),
  ],

  commands: {
    openStudio(ctx: CommandContext) {
      ctx.openPanel("studio");
    },
  },

  dispose() {},
};

export default plugin;
