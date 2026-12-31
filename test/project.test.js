"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const { contributes } = JSON.parse(read("package.json"));

test("every contributed command is registered, and every shortcut points at one", () => {
  const source = read("extension.js");
  const studio = /const STUDIO_COMMANDS = \{([^}]*)\}/.exec(source)[1];
  const registered = [
    ...Array.from(source.matchAll(/registerCommand\("([^"]+)"/g), (m) => m[1]),
    ...Array.from(studio.matchAll(/(\w+):/g), (m) => `gradientThemes.${m[1]}`),
  ];
  const ids = contributes.commands.map((c) => c.command);
  assert.deepStrictEqual([...registered].sort(), [...ids].sort());
  for (const { command, key } of contributes.keybindings) {
    assert.ok(ids.includes(command), `${key} runs unknown command ${command}`);
  }
  const keys = contributes.keybindings.map((k) => k.key);
  assert.strictEqual(new Set(keys).size, keys.length, "two commands share a default shortcut");
});

test("the preview page shows every theme in the manifest", () => {
  const cards = [...read("theme_preview.html").matchAll(/<div class="w-name">([^<]+)<\/div>/g)].map((m) => m[1]);
  assert.deepStrictEqual(cards, contributes.themes.map((t) => t.label));
});

const addColor = (expression) =>
  JSON.parse(
    execFileSync("python3", ["-B", "-c", `import json, add_color as a; print(json.dumps(${expression}))`], {
      cwd: ROOT,
      encoding: "utf8",
    })
  );

test("add_color.py keeps gray seeds gray", () => {
  const stops = addColor(`[a.generate_light_palette(240, 3.8)["gradient_stops"], a.generate_dark_palette(240, 3.8)["gradient_stops"]]`);
  for (const hex of stops.flat()) {
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    assert.ok(Math.max(...rgb) - Math.min(...rgb) <= 4, `${hex} is tinted`);
  }
});

test("add_color.py gives readable code for any seed", () => {
  const warnings = addColor(
    `[w for h in range(0, 360, 5) for s in (0, 10, 35, 100) for m, g in (("Light", a.generate_light_palette), ("Dark", a.generate_dark_palette)) for w in a.validate_palette(g(h, s), m)]`
  );
  assert.deepStrictEqual(warnings, []);
});
