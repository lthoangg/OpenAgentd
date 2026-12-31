"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadCuratedPalettes, encodeShareCode, parsePalette } = require("../lib/palettes");
const { buildThemeExtension } = require("../lib/vsix");

const root = path.join(__dirname, "..");
const STOPS = ["#9C4A2F", "#C97B5A", "#E0B08A", "#6F7F6A"];

test("curated palettes load from the Studio script", () => {
  const palettes = loadCuratedPalettes(root);
  assert.equal(palettes[0].name, "Gradient Classic");
  assert.equal(new Set(palettes.map((p) => p.name)).size, palettes.length);
  for (const { name, stops } of palettes) {
    assert.equal(stops.length, 4, name);
    stops.forEach((s) => assert.match(s, /^#[0-9A-F]{6}$/, name));
  }
  // The palettes that also ship as full themes must use the same colors
  const py = fs.readFileSync(path.join(root, "build_themes.py"), "utf8");
  const section = py.slice(py.indexOf("PALETTE_THEMES = {"), py.indexOf("THEMES_MANIFEST = ["));
  const themed = [...section.matchAll(/"(\w+)": (\[[^\]]+\])/g)];
  assert.equal(themed.length, 12);
  for (const [, name, stops] of themed) {
    assert.deepEqual(palettes.find((p) => p.name === name)?.stops, JSON.parse(stops), name);
  }
});

test("share codes round-trip any name", () => {
  for (const name of ["Terracotta", "Mai's Decade: 2#", "Hoàng hôn 🌇", "facade"]) {
    assert.deepEqual(parsePalette(`try this → ${encodeShareCode({ name, stops: STOPS })}`), { name, stops: STOPS });
  }
});

test("pasted colors are understood, anything else is refused", () => {
  assert.deepEqual(parsePalette("https://coolors.co/9c4a2f-c97b5a-e0b08a-6f7f6a").stops, STOPS);
  assert.deepEqual(parsePalette(STOPS.join(", ")).stops, STOPS);
  assert.equal(parsePalette("gradient:%E0%A4%A:9C4A2F-C97B5A-E0B08A-6F7F6A").name, "Shared Palette");
  for (const bad of ["", null, "#FFF #000 #111 #222", "gradient:x:9C4A2F-C97B5A"]) {
    assert.equal(parsePalette(bad), null);
  }
});

test("saved palettes become a valid .vsix", () => {
  const made = buildThemeExtension({ name: 'A <b> & "c"', stops: STOPS }, "1.0.5");
  assert.equal(made.extensionId, "my-gradient-themes.gradient-palette-a-b-c");
  assert.equal(buildThemeExtension({ name: "夕日", stops: STOPS }, "1.0.0").fileName, "gradient-palette-5915-65e5.vsix");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gradient-vsix-"));
  const file = path.join(dir, made.fileName);
  fs.writeFileSync(file, made.vsix);
  const script = "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; z.extractall(sys.argv[2])";
  execFileSync("python3", ["-c", script, file, dir]);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "extension", "package.json"), "utf8"));
  assert.equal(manifest.version, "1.0.5");
  for (const theme of manifest.contributes.themes) {
    const json = JSON.parse(fs.readFileSync(path.join(dir, "extension", theme.path), "utf8"));
    assert.equal(json.name, theme.label);
  }
  assert.ok(!fs.readFileSync(path.join(dir, "extension.vsixmanifest"), "utf8").includes("<b>"));
});
