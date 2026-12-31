"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const overlay = require("../lib/overlay");
const settings = require("../lib/settings");
const { uninstall, STATE_FILE } = require("../uninstall");

const ORIGINAL = `<!DOCTYPE html>
<html>
	<head>
		<meta charset="utf-8" />
		<meta
			http-equiv="Content-Security-Policy"
			content="default-src 'none';"
		/>
	</head>
	<body aria-label=""></body>
	<script src="./workbench.js" type="module"></script>
</html>
`;
const block = (body) =>
  `<!-- !! VSCODE-GRADIENT-THEMES-START abc !! -->\n<script>${body}</script>\n<!-- !! VSCODE-GRADIENT-THEMES-END !! -->`;

function tempWorkbench(html = ORIGINAL) {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), "gradient-test-"));
  const dir = path.join(app, "resources", "app", "out", "vs", "code", "electron-browser", "workbench");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "workbench.html");
  fs.writeFileSync(file, html);
  return { app, dir, file, read: () => fs.readFileSync(file, "utf8") };
}

test("patching and unpatching gives back the original file", () => {
  const { dir, file, read } = tempWorkbench();
  overlay.applyPatch(file, block("one"));
  overlay.applyPatch(file, block("two"));
  assert.equal(read().match(/GRADIENT-THEMES-START/g).length, 1);
  assert.ok(read().includes("two"));
  assert.equal(overlay.removePatch(file), true);
  assert.equal(read(), ORIGINAL);
  assert.deepEqual(fs.readdirSync(dir), ["workbench.html"]);
});

test("a script containing replacement patterns is injected as is", () => {
  const body = "a.replace(/x/, \"$&$'$`$1\")";
  assert.ok(overlay.patchHtml(ORIGINAL, block(body)).includes(body));
});

test("a VS Code update never gets rolled back to the old file", () => {
  const { file, read } = tempWorkbench();
  overlay.applyPatch(file, block("one"));
  const updated = ORIGINAL.replace("workbench.js", "workbench-v2.js");
  fs.writeFileSync(file, updated);
  assert.equal(overlay.removePatch(file), false);
  assert.equal(read(), updated);

  overlay.applyPatch(file, block("one"));
  const newer = ORIGINAL.replace("workbench.js", "workbench-v3.js");
  fs.writeFileSync(file, newer);
  overlay.applyPatch(file, block("one"));
  overlay.removePatch(file);
  assert.equal(read(), newer);
});

test("another extension's edits survive", () => {
  const { file, read } = tempWorkbench();
  overlay.applyPatch(file, block("one"));
  fs.writeFileSync(file, read().replace("</html>", "<style>.theirs{}</style>\n</html>"));
  overlay.removePatch(file);
  assert.ok(read().includes(".theirs"));
  assert.ok(!read().includes("GRADIENT-THEMES"));
});

test("the real extension files build a block with a matching hash", () => {
  const { hash, block: real } = overlay.buildInjectionBlock(path.join(__dirname, ".."));
  const html = overlay.patchHtml(ORIGINAL, real);
  assert.ok(overlay.hasHash(html, hash));
  assert.equal(overlay.unpatchHtml(html, ORIGINAL), ORIGINAL);
  // A web request here holds up every window's startup, and file:// is blocked by VS Code
  assert.ok(!/@import|url\("?(https?|file):/.test(real), "the overlay must not load anything from the web");
  assert.ok(real.includes('url("vscode-file://vscode-app/'));
});

const GPU = "terminal.integrated.gpuAcceleration";
const PAIRS = "editor.bracketPairColorization.enabled";

test("enable records earlier values and disable puts them back", () => {
  const current = { [GPU]: "on" };
  const plan = settings.planEnable(current, {}, false);
  assert.deepEqual(plan.previous[GPU], { value: "on" });
  assert.deepEqual(plan.previous[PAIRS], {});
  Object.assign(current, plan.writes);
  assert.equal(current[GPU], "off");

  // Enabling again must not record our own values, or re-force one the user has changed
  current[PAIRS] = true;
  const again = settings.planEnable(current, plan.previous, false);
  assert.deepEqual(again.writes, {});
  assert.deepEqual(again.previous, plan.previous);

  const restore = settings.planRestore(current, plan.previous);
  assert.equal(restore[GPU], "on");
  assert.ok(!(PAIRS in restore));
});

test("values forced by older versions are treated as ours", () => {
  const forced = { ...settings.OVERLAY_SETTINGS };
  const upgrade = settings.planEnable(forced, {}, true);
  assert.deepEqual(settings.planRestore(forced, upgrade.previous)[GPU], undefined);
  assert.ok(GPU in settings.planRestore(forced, upgrade.previous));
  const fresh = settings.planEnable(forced, {}, false);
  assert.equal(settings.planRestore(forced, fresh.previous)[GPU], "off");
});

test("settings.json edits keep comments and formatting", () => {
  const text = `// my settings
{
  "a": [1, { "${GPU}": "off" }], // nested, not ours
  /* note */ "${GPU}": "off",
  "b": "https://example.com/{x}", // keep me
  "${PAIRS}": false
}
`;
  assert.equal(
    settings.restoreSettingsText(text, { [GPU]: { value: "on" }, [PAIRS]: {} }),
    `// my settings
{
  "a": [1, { "${GPU}": "off" }], // nested, not ours
  /* note */ "${GPU}": "on",
  "b": "https://example.com/{x}" // keep me
}
`
  );
  assert.equal(
    settings.restoreSettingsText(`{"${GPU}":"off"}`, { [GPU]: {} }),
    "{}"
  );
  assert.equal(
    settings.restoreSettingsText(`{\r\n  "${GPU}": "off",\r\n  "z": 1,\r\n}`, { [GPU]: {} }),
    `{\r\n  "z": 1,\r\n}`
  );
  for (const broken of ["", "{", '{"a": 1}}', '{"a" 1}', '["x"]', '{"a": "x']) {
    assert.equal(settings.restoreSettingsText(broken, { [GPU]: {} }), null, broken);
  }
});

test("uninstalling cleans up, with or without saved state", () => {
  for (const withState of [true, false]) {
    const { app, file, read } = tempWorkbench();
    overlay.applyPatch(file, block("one"));
    const ext = fs.mkdtempSync(path.join(os.tmpdir(), "gradient-ext-"));
    const settingsPath = path.join(ext, "settings.json");
    fs.writeFileSync(settingsPath, `{\n  "${GPU}": "off",\n  "x": 1\n}\n`);
    if (withState) {
      fs.writeFileSync(
        path.join(ext, STATE_FILE),
        JSON.stringify({ htmlPaths: [file], settingsPath, previousSettings: { [GPU]: {} } })
      );
    }
    uninstall(ext, withState ? "/nowhere/node" : path.join(app, "bin", "code"));
    assert.equal(read(), ORIGINAL);
    const expected = withState ? `{\n  "x": 1\n}\n` : `{\n  "${GPU}": "off",\n  "x": 1\n}\n`;
    assert.equal(fs.readFileSync(settingsPath, "utf8"), expected);
  }
});
