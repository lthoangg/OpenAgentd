"use strict";

/**
 * Adds the gradient overlay to VS Code's workbench.html and takes it out again.
 * Shared by the extension, uninstall.js (which runs without the `vscode` API) and install.py.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const START = "<!-- !! VSCODE-GRADIENT-THEMES-START";
const END = "<!-- !! VSCODE-GRADIENT-THEMES-END !! -->";
const LEGACY_MARK = "PRISM 4-COLOR RAINBOW BLEND ENGINE";
const CSP_META = /<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/i;

const WORKBENCH_DIRS = [
  ["vs", "code", "electron-sandbox", "workbench"],
  ["vs", "code", "electron-browser", "workbench"],
  ["vs", "code", "electron-sandbox"],
  ["vs", "code", "electron-browser"],
].map((parts) => path.join(...parts));
const WORKBENCH_FILES = [
  "workbench.html",
  "workbench.esm.html",
  "workbench-dev.html",
  "workbench-apc-extension.html",
];

function toFileUrl(fsPath) {
  const normalized = fsPath.replace(/\\/g, "/");
  return `file://${normalized.startsWith("/") ? "" : "/"}${normalized}`;
}

/** Find every workbench HTML file below the given folders. */
function locateWorkbenchHtmls(roots) {
  const found = new Set();
  for (const root of roots) {
    for (const dir of WORKBENCH_DIRS) {
      for (const file of WORKBENCH_FILES) {
        const candidate = path.join(root, dir, file);
        if (fs.existsSync(candidate)) found.add(candidate);
      }
    }
  }
  return [...found];
}

function buildInjectionBlock(extensionPath) {
  // VS Code windows refuse file:// addresses, but serve extension files under this one
  const fontUrl = encodeURI(toFileUrl(path.join(extensionPath, "media", "Comfortaa.ttf"))).replace(
    "file://",
    "vscode-file://vscode-app"
  );
  const css = fs
    .readFileSync(path.join(extensionPath, "css", "rainbow-gradient-light.css"), "utf8")
    .replace('url("../media/Comfortaa.ttf")', () => `url("${fontUrl}")`);
  const js = fs.readFileSync(path.join(extensionPath, "js", "gradient-randomizer.js"), "utf8");
  const hash = crypto.createHash("sha1").update(`${css}\n${js}`).digest("hex").slice(0, 16);
  return {
    hash,
    block: [`${START} ${hash} !! -->`, `<style>${css}</style>`, `<script>${js}</script>`, END].join("\n"),
  };
}

const isPatched = (html) => html.includes(START) || html.includes(LEGACY_MARK);
const hasHash = (html, hash) => html.includes(`${START} ${hash} !! -->`);

function stripBlocks(html) {
  let cleaned = html.replace(
    /<!-- !! VSCODE-GRADIENT-THEMES-START[\s\S]*?<!-- !! VSCODE-GRADIENT-THEMES-END !! -->\n*/g,
    ""
  );
  // Early versions were injected through the Custom CSS extension
  if (cleaned.includes("<!-- !! VSCODE-CUSTOM-CSS-START !! -->") && cleaned.includes(LEGACY_MARK)) {
    cleaned = cleaned
      .replace(/<!-- !! VSCODE-CUSTOM-CSS-SESSION-ID [\w-]+ !! -->\n*/g, "")
      .replace(/<!-- !! VSCODE-CUSTOM-CSS-START !! -->[\s\S]*?<!-- !! VSCODE-CUSTOM-CSS-END !! -->\n*/g, "");
  }
  return cleaned;
}

function patchHtml(html, block) {
  const clean = stripBlocks(html).replace(CSP_META, "");
  const anchor = /<\/html>/i.test(clean) ? /<\/html>/i : /<\/head>/i;
  // A replacer function, because the injected script may contain `$&`-style sequences
  return clean.replace(anchor, (tag) => `${block}\n${tag}`);
}

/**
 * Undo patchHtml. If the only difference from the backup is ours, the original comes back exactly.
 * If another extension has edited the file since, its edits stay and only our block is removed.
 */
function unpatchHtml(html, backup) {
  if (!isPatched(html)) return html;
  const stripped = stripBlocks(html);
  const squash = (text) => text.replace(/\s+/g, "");
  if (backup && squash(stripped) === squash(backup.replace(CSP_META, ""))) return backup;
  return stripped;
}

const backupPathsFor = (htmlPath) => [
  `${htmlPath}.gradient-themes.bak`,
  // Written by older versions of install.py
  path.join(path.dirname(htmlPath), "workbench.gradient-themes.bak"),
];

function applyPatch(htmlPath, block) {
  const html = fs.readFileSync(htmlPath, "utf8");
  const [backupPath] = backupPathsFor(htmlPath);
  // An unpatched file is the current original: always save it, so a VS Code update can never leave
  // us holding (and later restoring) the previous version's file.
  if (!isPatched(html)) {
    fs.writeFileSync(backupPath, html, "utf8");
  } else if (!fs.existsSync(backupPath)) {
    fs.writeFileSync(backupPath, stripBlocks(html), "utf8");
  }
  fs.writeFileSync(htmlPath, patchHtml(html, block), "utf8");
}

function removePatch(htmlPath) {
  const html = fs.readFileSync(htmlPath, "utf8");
  const [current, legacy] = backupPathsFor(htmlPath);
  const candidates = [current];
  if (path.basename(htmlPath) === "workbench.html") candidates.push(legacy);
  const backups = candidates.filter((file) => fs.existsSync(file));
  const restored = unpatchHtml(html, backups.length ? fs.readFileSync(backups[0], "utf8") : null);
  if (restored !== html) fs.writeFileSync(htmlPath, restored, "utf8");
  backups.forEach((file) => fs.unlinkSync(file));
  return restored !== html;
}

module.exports = {
  toFileUrl,
  locateWorkbenchHtmls,
  buildInjectionBlock,
  isPatched,
  hasHash,
  patchHtml,
  unpatchHtml,
  applyPatch,
  removePatch,
};

// CLI for install.py: node lib/overlay.js patch <extensionPath> <workbench.html>...
if (require.main === module) {
  const [command, extensionPath, ...files] = process.argv.slice(2);
  if (command !== "patch" || !extensionPath) {
    console.error("Usage: node lib/overlay.js patch <extensionPath> <workbench.html>...");
    process.exit(2);
  }
  const { block } = buildInjectionBlock(extensionPath);
  for (const file of files) {
    try {
      applyPatch(file, block);
      console.log(`[OK] Patched workbench HTML: ${file}`);
    } catch (err) {
      console.log(`[WARN] Could not patch ${file}: ${err.message}`);
    }
  }
}
