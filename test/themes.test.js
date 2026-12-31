"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { contrast, oklabDistance, hexToOklch } = require("../lib/color");
const { simulate, CVD_KINDS } = require("../lib/cvd");
const { themeFromPalette } = require("../lib/theme-factory");

const root = path.join(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const themes = pkg.contributes.themes.map((entry) => ({
  ...entry,
  json: JSON.parse(fs.readFileSync(path.join(root, entry.path), "utf8")),
}));

// Every place the generator puts readable text, with the surfaces it sits on
const TEXT_PAIRS = [
  ["button.foreground", "button.background"],
  ["button.foreground", "button.hoverBackground"],
  ["badge.foreground", "badge.background"],
  ["activityBarBadge.foreground", "activityBarBadge.background"],
  ["statusBar.debuggingForeground", "statusBar.debuggingBackground"],
  ["statusBarItem.remoteForeground", "statusBarItem.remoteBackground"],
  ["tab.inactiveForeground", "tab.inactiveBackground"],
  ["activityBar.inactiveForeground", "activityBar.background"],
  ["titleBar.inactiveForeground", "titleBar.inactiveBackground"],
  ["input.placeholderForeground", "input.background"],
  ["gitDecoration.ignoredResourceForeground", "sideBar.background"],
  ["sideBarSectionHeader.foreground", "sideBarSectionHeader.background"],
  ["statusBar.foreground", "statusBar.background"],
];

function assertReadable(json, min) {
  const c = json.colors;
  for (const { name, settings } of json.tokenColors) {
    const ratio = contrast(settings.foreground, c["editor.background"]);
    assert.ok(ratio >= min, `${json.name}: ${name} is ${ratio.toFixed(2)}:1`);
  }
  for (const [fg, bg] of TEXT_PAIRS) {
    const ratio = contrast(c[fg], c[bg]);
    assert.ok(ratio >= min, `${json.name}: ${fg} is ${ratio.toFixed(2)}:1`);
  }
  const lines = contrast(c["editorLineNumber.foreground"], c["editorGutter.background"]);
  assert.ok(lines >= Math.min(min, 4), `${json.name}: line numbers are ${lines.toFixed(2)}:1`);
  assert.ok(contrast(c.focusBorder, c["sideBar.background"]) >= 3, `${json.name}: focus ring`);
  assert.equal(c.focusBorder.length, 7, `${json.name}: focus ring must be opaque`);
}

for (const { label, uiTheme, json } of themes) {
  test(`${label} is readable`, () => {
    assert.equal(json.name, label);
    assert.equal(json.type, uiTheme === "vs" || uiTheme === "hc-light" ? "light" : "dark");
    assertReadable(json, uiTheme.startsWith("hc") ? 7 : 4.5);
    for (const [key, value] of Object.entries(json.colors)) {
      assert.match(value, /^#([0-9a-f]{6}|[0-9a-f]{8})$/i, `${label}: ${key}`);
    }
    // xterm.js needs a transparent background that still carries the real RGB
    assert.match(json.colors["terminal.background"], /^#[0-9A-F]{6}00$/);
  });
}

test("theme files and package.json match", () => {
  const listed = themes.map((t) => path.basename(t.path)).sort();
  assert.deepEqual(fs.readdirSync(path.join(root, "themes")).sort(), listed);
  assert.equal(new Set(themes.map((t) => t.label)).size, themes.length);
});

test("Midnight is true black", () => {
  const { colors } = themes.find((t) => t.label.endsWith("Midnight")).json;
  for (const key of ["editor.background", "sideBar.background", "activityBar.background"]) {
    assert.equal(colors[key].slice(0, 7), "#000000");
  }
});

test("terminal colors are the colors programs ask for", () => {
  const hues = { Red: 25, Green: 148, Yellow: 85, Blue: 255 };
  for (const { label, json } of themes) {
    for (const [name, hue] of Object.entries(hues)) {
      for (const key of [`terminal.ansi${name}`, `terminal.ansiBright${name}`]) {
        const off = Math.abs(((hexToOklch(json.colors[key])[2] - hue + 540) % 360) - 180);
        assert.ok(off <= 35, `${label}: ${key} is ${json.colors[key]}`);
      }
    }
  }
});

test("colorblind themes keep code and diff colors apart", () => {
  const views = [(hex) => hex, ...CVD_KINDS.map((kind) => (hex) => simulate(hex, kind))];
  for (const { label, json } of themes.filter((t) => t.label.includes("Colorblind"))) {
    const s = json.semanticTokenColors;
    const c = json.colors;
    const comment = json.tokenColors.find((t) => t.scope.includes("comment")).settings.foreground;
    const code = [s.keyword, s.function, s.string, s.type, s.number, comment, c["editor.foreground"]];
    const pairs = [
      ["editorGutter.addedBackground", "editorGutter.deletedBackground"],
      ["gitDecoration.addedResourceForeground", "gitDecoration.deletedResourceForeground"],
      ["gitDecoration.addedResourceForeground", "gitDecoration.modifiedResourceForeground"],
      ["terminal.ansiRed", "terminal.ansiGreen"],
      ["terminal.ansiRed", "terminal.ansiYellow"],
      ["terminal.ansiGreen", "terminal.ansiYellow"],
      ["terminal.ansiBrightRed", "terminal.ansiBrightGreen"],
      ["terminal.ansiBrightRed", "terminal.ansiBrightYellow"],
      ["terminal.ansiBrightGreen", "terminal.ansiBrightYellow"],
    ].map((keys) => keys.map((key) => c[key]));
    code.forEach((a, i) => code.slice(i + 1).forEach((b) => pairs.push([a, b])));
    for (const view of views) {
      for (const [a, b] of pairs) {
        const d = oklabDistance(view(a), view(b));
        assert.ok(d >= 0.09, `${label}: ${a} and ${b} look alike (${d.toFixed(3)})`);
      }
    }
  }
});

test("any 4 colors make a readable theme with distinct code colors", () => {
  const palettes = [
    ["#000000", "#000000", "#000000", "#000000"],
    ["#FFFFFF", "#FFFFFF", "#FFFFFF", "#FFFFFF"],
    ["#FFFF00", "#FFFF00", "#FFFF00", "#FFFF00"],
    ["#0000FF", "#00FF00", "#FF0000", "#FF00FF"],
  ];
  let seed = 11;
  const random = () => (seed = (seed * 16807) % 2147483647) % 0x1000000;
  for (let i = 0; i < 150; i++) {
    palettes.push([0, 1, 2, 3].map(() => `#${random().toString(16).padStart(6, "0")}`));
  }
  for (const stops of palettes) {
    for (const type of ["light", "dark"]) {
      const json = themeFromPalette(`${stops.join(" ")} ${type}`, type, stops);
      assertReadable(json, 4.5);
      const s = json.semanticTokenColors;
      const main = [s.keyword, s.function, s.string, s.type];
      main.forEach((a, i) =>
        main.slice(i + 1).forEach((b) => {
          assert.ok(oklabDistance(a, b) >= 0.045, `${json.name}: ${a} and ${b} look alike`);
        })
      );
    }
  }
});
