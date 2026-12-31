"use strict";

/**
 * VS Code runs this after the extension is uninstalled (`vscode:uninstall` in package.json).
 * It removes the overlay from workbench.html and puts the user's editor settings back.
 * The `vscode` API is not available here, and VS Code stops the script after 5 seconds.
 */

const fs = require("fs");
const path = require("path");
const { locateWorkbenchHtmls, removePatch } = require("./lib/overlay");
const { restoreSettingsText } = require("./lib/settings");

const STATE_FILE = ".overlay-state.json";

function readState(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), "utf8"));
  } catch (_) {
    return {};
  }
}

/** The app folder relative to the running executable, in case the saved state is missing. */
function guessAppRoots(execPath) {
  const roots = [];
  for (let dir = path.dirname(execPath); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    roots.push(path.join(dir, "resources", "app", "out"), path.join(dir, "Resources", "app", "out"));
  }
  return roots;
}

function uninstall(dir, execPath) {
  const state = readState(dir);
  const files = new Set([
    ...(state.htmlPaths || []).filter((file) => fs.existsSync(file)),
    ...locateWorkbenchHtmls(guessAppRoots(execPath)),
  ]);
  for (const file of files) {
    try {
      if (removePatch(file)) console.log(`Restored ${file}`);
    } catch (err) {
      console.error(`Could not restore ${file}: ${err.message}`);
    }
  }

  if (state.settingsPath && state.previousSettings && fs.existsSync(state.settingsPath)) {
    const text = fs.readFileSync(state.settingsPath, "utf8");
    const restored = restoreSettingsText(text, state.previousSettings);
    if (restored === null) {
      console.error(`Left ${state.settingsPath} alone: it could not be parsed.`);
    } else if (restored !== text) {
      fs.writeFileSync(state.settingsPath, restored, "utf8");
      console.log(`Restored editor settings in ${state.settingsPath}`);
    }
  }
}

module.exports = { uninstall, STATE_FILE };

if (require.main === module) uninstall(__dirname, process.execPath);
