import { describe, expect, it, mock } from "bun:test";
import { mkdtempSync, readFileSync, existsSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const tmpDataDir = mkdtempSync(join(tmpdir(), "oa-gradient-themes-test-"));
const emitted: Array<{ panel: string; event: string; payload: unknown }> = [];

mock.module("openagentd", () => ({
  defineTool: (t: unknown) => t,
  bundle: {
    name: "gradient-themes",
    root: resolve(import.meta.dir, ".."),
    dataDir: tmpDataDir,
  },
  fs: {
    readText: (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : null),
    writeText: (p: string, text: string) => writeFileSync(p, text, "utf8"),
    exists: (p: string) => existsSync(p),
    remove: (p: string) => {
      if (!existsSync(p)) return false;
      rmSync(p);
      return true;
    },
    mkdir: (p: string) => mkdirSync(p, { recursive: true }),
  },
  log: { debug() {}, info() {}, warn() {}, error() {} },
  ui: {
    emit: (panel: string, event: string, payload: unknown) => {
      emitted.push({ panel, event, payload });
    },
    setStatus: () => {},
  },
}));

const { CURATED_PALETTES, parseFourHexStops, rgbToHex, generateProceduralPalette } = await import(
  "../dev.openagentd/palettes.ts"
);
const {
  BUILTIN_THEMES,
  PUBLIC_OPENAGENTD_TOKENS,
  buildAllShippedThemeFiles,
  compositeWashOverBg,
  contrastRatio,
} = await import("../dev.openagentd/themes.ts");
const { default: plugin, BASE_PAIRS } = await import("../dev.openagentd/plugin.ts");

function toolByName(name: string) {
  const found = (plugin.tools ?? []).find((t: any) => t.name === name);
  if (!found) throw new Error(`Missing tool ${name}`);
  return found;
}

const dummyCtx: any = {
  sessionId: "test-session",
  agentName: "test",
  workspace: null,
  callId: "call-1",
  files: {},
  signal: { aborted: false, reason: null, addEventListener() {}, removeEventListener() {}, throwIfAborted() {} },
};

const COLOR_RE = /^(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(\s*,\s*(0|1|0?\.\d+))?\s*\))$/;

describe("gradient-themes OpenAgentd 4.1+ plugin", () => {
  it("ships 31 curated palettes (including Pure Gray), 6 base pairs, and 36 native theme JSON files", () => {
    expect(CURATED_PALETTES.length).toBe(31);
    expect(CURATED_PALETTES.some((p) => p.name === "Pure Gray" && p.category === "pure")).toBe(true);
    expect(BASE_PAIRS.length).toBe(6);
    expect(BUILTIN_THEMES.length).toBe(13);
    expect(buildAllShippedThemeFiles().length).toBe(36);
  });

  it("matches plugin.json manifest declarations and passes WCAG AA >=4.5:1 contrast across all 72 variants", () => {
    const root = resolve(import.meta.dir, "..");
    const manifest = JSON.parse(readFileSync(join(root, "plugin.json"), "utf8"));
    expect(manifest.name).toBe("gradient-themes");
    expect(manifest.version).toBe("1.2.0");
    const oa = manifest.extensions["dev.openagentd"];
    expect(oa.api).toBe(2);
    expect(oa.engines).toEqual({ openagentd: ">=4.1.0" });
    expect(oa.permissions).toEqual({});

    const contributes = oa.contributes;
    expect(contributes.statusItems).toBeUndefined();
    expect(contributes.commands).toHaveLength(1);
    expect(contributes.commands[0].id).toBe("open-studio");
    expect(contributes.keybindings).toEqual([
      { command: "open-studio", key: "Mod+Alt+Shift+P" },
    ]);
    expect(Object.keys(plugin.commands ?? {})).toEqual(["openStudio"]);

    for (const panel of contributes.panels) {
      expect(existsSync(join(root, "dev.openagentd", panel.entry))).toBe(true);
    }
    expect(existsSync(join(root, "dev.openagentd", contributes.settings.entry))).toBe(true);

    expect(contributes.themes.length).toBe(36);
    expect(contributes.themes.some((t: any) => t.id === "pure-gray")).toBe(true);
    const seenThemeIds = new Set<string>();
    for (const entry of contributes.themes) {
      expect(seenThemeIds.has(entry.id)).toBe(false);
      seenThemeIds.add(entry.id);
      const filePath = join(root, "dev.openagentd", entry.path);
      expect(existsSync(filePath)).toBe(true);
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      expect(parsed.schema_version).toBe(1);
      expect(typeof parsed.name).toBe("string");
      expect(parsed.name.length).toBeGreaterThan(0);
      expect(parsed.name.length).toBeLessThanOrEqual(60);

      const wash = parsed.effects?.wash;
      expect(wash).toBeTruthy();
      expect(wash.stops.length).toBe(4);
      expect(wash.strength).toBeGreaterThanOrEqual(0.05);
      expect(wash.strength).toBeLessThanOrEqual(1.0);

      for (const polarity of ["light", "dark"] as const) {
        const tokens = parsed[polarity] as Record<string, string>;
        expect(Object.keys(tokens).length).toBe(PUBLIC_OPENAGENTD_TOKENS.size);
        for (const [key, val] of Object.entries(tokens)) {
          expect(PUBLIC_OPENAGENTD_TOKENS.has(key)).toBe(true);
          expect(COLOR_RE.test(val)).toBe(true);
        }

        const bgPage = tokens["--bg-page"];
        const washBgs = wash.stops.map((stop: [number, number, number]) =>
          compositeWashOverBg(bgPage, stop, wash.strength)
        );
        const surfaces = [bgPage, tokens["--bg-card"], tokens["--bg-sidebar"], ...washBgs];
        for (const bg of surfaces) {
          expect(contrastRatio(tokens["--color-text"], bg)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(tokens["--color-text-2"], bg)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(tokens["--color-text-muted"], bg)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(tokens["--color-text-subtle"], bg)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(tokens["--color-accent"], bg)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(tokens["--color-error"], bg)).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrastRatio(tokens["--color-text-on-accent"], tokens["--color-accent"])).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(tokens["--color-text-on-selected"], tokens["--color-fill-selected"])).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(tokens["--color-text-on-highlight"], tokens["--color-fill-highlight"])).toBeGreaterThanOrEqual(4.5);

        for (const syn of [
          "--color-syn-comment",
          "--color-syn-keyword",
          "--color-syn-function",
          "--color-syn-string",
          "--color-syn-number",
          "--color-syn-type",
          "--color-syn-operator",
        ]) {
          expect(contrastRatio(tokens[syn], bgPage)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("exposes only the 7 lean theme-builder tools with no unused host calls", () => {
    expect((plugin.tools ?? []).map((t: any) => t.name)).toEqual([
      "get_state",
      "set_palette",
      "roll_palette",
      "rotate_corners",
      "set_theme",
      "set_intensity",
      "export_theme_json",
    ]);
    const pluginSrc = readFileSync(resolve(import.meta.dir, "../dev.openagentd/plugin.ts"), "utf8");
    expect(pluginSrc).not.toContain("setTheme");
    expect(pluginSrc).not.toContain("setStatus");
    expect(existsSync(join(tmpDataDir, "state.json"))).toBe(true);
  });

  it("supports presets, 4-hex custom colors, rolling, rotating, base pairs, 1:1 wash strength, and WCAG AA JSON export", async () => {
    const gray = JSON.parse((await toolByName("set_palette").run({ name: "Pure Gray" }, dummyCtx)) as string);
    expect(gray.state.paletteName).toBe("Pure Gray");
    expect(gray.shippedThemeCount).toBe(36);

    const beforeStops = gray.state.stops;
    const rotated = JSON.parse((await toolByName("rotate_corners").run({}, dummyCtx)) as string);
    expect(rotated.state.stops[0]).toEqual(beforeStops[1]);
    expect(rotated.state.stops[3]).toEqual(beforeStops[0]);

    const hexApplied = JSON.parse(
      (await toolByName("set_palette").run(
        { name: "Steel Forge", colors: "#1E3A8A #475569 #B45309 #0EA5E9" },
        dummyCtx
      )) as string
    );
    expect(hexApplied.state.stops.map(rgbToHex)).toEqual(["#1E3A8A", "#475569", "#B45309", "#0EA5E9"]);
    expect(hexApplied.exportMeta.slug).toBe("gradient-steel-forge");

    const rolled = JSON.parse((await toolByName("roll_palette").run({ mode: "procedural" }, dummyCtx)) as string);
    expect(rolled.state.paletteName).toMatch(/^Gradient #\d+°$/);

    const themed = JSON.parse(
      (await toolByName("set_theme").run({ theme: "glacier-dark", syntaxMode: "palette" }, dummyCtx)) as string
    );
    expect(themed.state.themeId).toBe("glacier");
    expect(themed.state.syntaxMode).toBe("palette");

    // 1:1 wash strength mapping (0.05..=1.0)
    const maxState = JSON.parse((await toolByName("set_intensity").run({ intensity: 9.5 }, dummyCtx)) as string);
    expect(maxState.state.intensity).toBe(1.0);
    const maxJson = JSON.parse((await toolByName("export_theme_json").run({ name: "Steel Forge" }, dummyCtx)) as string);
    expect(maxJson.schema_version).toBe(1);
    expect(maxJson.name).toBe("Steel Forge");
    expect(maxJson.effects.wash.strength).toBe(1.0);
    expect(contrastRatio(maxJson.light["--color-text-subtle"], maxJson.light["--bg-page"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(maxJson.dark["--color-accent"], maxJson.dark["--bg-page"])).toBeGreaterThanOrEqual(4.5);

    const halfState = JSON.parse((await toolByName("set_intensity").run({ intensity: 0.5 }, dummyCtx)) as string);
    expect(halfState.state.intensity).toBe(0.5);
    const halfJson = JSON.parse((await toolByName("export_theme_json").run({}, dummyCtx)) as string);
    expect(halfJson.effects.wash.strength).toBe(0.5);

    const offState = JSON.parse((await toolByName("set_intensity").run({ enabled: false }, dummyCtx)) as string);
    expect(offState.state.overlayEnabled).toBe(false);
    const offJson = JSON.parse((await toolByName("export_theme_json").run({}, dummyCtx)) as string);
    expect(offJson.effects).toBeUndefined();

    const openedPanels: string[] = [];
    plugin.commands!.openStudio({
      settings: {},
      workspace: null,
      sessionId: null,
      toast() {},
      openPanel: (id: string) => openedPanels.push(id),
      composeMessage() {},
    });
    expect(openedPanels).toEqual(["studio"]);
    expect(emitted.length).toBeGreaterThan(0);
    expect(parseFourHexStops("#EA4335 #FBBC04 #34A853 #4285F4")?.length).toBe(4);
    expect(generateProceduralPalette().stops.length).toBe(4);
  });
});
