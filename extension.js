"use strict";

const vscode = require("vscode");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const https = require("https");

const overlay = require("./lib/overlay");
const { OVERLAY_SETTINGS, planEnable, planRestore } = require("./lib/settings");
const { loadCuratedPalettes, encodeShareCode, parsePalette } = require("./lib/palettes");
const { StudioLink } = require("./lib/studio-link");
const { PUBLISHER: SAVED_THEME_PUBLISHER, buildThemeExtension } = require("./lib/vsix");
const { STATE_FILE } = require("./uninstall");

const pkgJson = require("./package.json");
const EXTENSION_ID = `${pkgJson.publisher}.${pkgJson.name}`;
const EXTENSION_VERSION = pkgJson.version;
const GITHUB_REPO_URL = "https://github.com/iamqazolp/vscode-gradient-themes";
const GITHUB_ISSUES_URL = "https://github.com/iamqazolp/vscode-gradient-themes/issues";
const MARKETPLACE_URL =
  "https://marketplace.visualstudio.com/items?itemName=iamqazolp.vscode-gradient-themes";
const AUTHOR_USERNAMES = new Set(["iamqazolp"]);

const PREVIOUS_SETTINGS_KEY = "overlay.previousSettings";
const BLOCKED_NOTICE_KEY = "blockedOverlayNotice";
const LIBRARY_KEY = "studio.library";

let telemetryLogger = null;
let telemetryOutputChannel = null;
let isExcludedAuthorEnv = false;
let isAuthorEnvironment = false;

function detectIsAuthorEnvironment(context) {
  try {
    if (context && context.extensionMode === vscode.ExtensionMode.Development) {
      return true;
    }
    const username = String((os.userInfo() && os.userInfo().username) || "")
      .trim()
      .toLowerCase();
    if (AUTHOR_USERNAMES.has(username)) {
      return true;
    }
    const home = os.homedir();
    if (home.toLowerCase().includes("iamqazolp")) {
      return true;
    }
    if (
      fs.existsSync(
        path.join(home, "Documents", "Projects", "vscode-gradient-themes", "install.py")
      )
    ) {
      return true;
    }
  } catch (_) {}
  return false;
}

function getAnonymousDistinctId() {
  const raw = String((vscode.env && vscode.env.machineId) || "anonymous");
  return crypto
    .createHash("sha256")
    .update(`vscode-gradient-themes:${raw}`)
    .digest("hex")
    .slice(0, 24);
}

function initTelemetry(context) {
  isExcludedAuthorEnv = detectIsAuthorEnvironment(context);
  isAuthorEnvironment = isExcludedAuthorEnv;
  telemetryOutputChannel = vscode.window.createOutputChannel("VSCode Gradient Themes");
  context.subscriptions.push(telemetryOutputChannel);

  const extVersion =
    (context &&
      context.extension &&
      context.extension.packageJSON &&
      context.extension.packageJSON.version) ||
    EXTENSION_VERSION;

  const sender = {
    sendEventData(eventName, data) {
      const enabledByCfg = vscode.workspace
        .getConfiguration("gradientThemes")
        .get("telemetry", true);
      if (!enabledByCfg || !vscode.env.isTelemetryEnabled) {
        return;
      }
      const payload = Object.assign(
        {
          distinct_id: getAnonymousDistinctId(),
          appName: vscode.env.appName || "VSCode",
          vscodeVersion: vscode.version,
          platform: process.platform,
          arch: process.arch,
          extVersion,
          colorTheme:
            vscode.workspace.getConfiguration("workbench").get("colorTheme") || "unknown",
          timestamp: new Date().toISOString(),
        },
        data || {}
      );
      if (isExcludedAuthorEnv) {
        if (telemetryOutputChannel) {
          telemetryOutputChannel.appendLine(
            `[Telemetry:AuthorExcluded] ${eventName} ${JSON.stringify(payload)}`
          );
        }
        return;
      }
      if (telemetryOutputChannel) {
        telemetryOutputChannel.appendLine(
          `[Telemetry:Event] ${eventName} ${JSON.stringify(payload)}`
        );
      }
    },
    sendErrorData(error, data) {
      if (isExcludedAuthorEnv) {
        if (telemetryOutputChannel) {
          telemetryOutputChannel.appendLine(
            `[Telemetry:AuthorExcludedError] ${error && error.message ? error.message : error}`
          );
        }
        return;
      }
      if (telemetryOutputChannel) {
        telemetryOutputChannel.appendLine(
          `[Telemetry:Error] ${error && error.message ? error.message : error} ${JSON.stringify(
            data || {}
          )}`
        );
      }
    },
  };

  if (typeof vscode.env.createTelemetryLogger === "function") {
    telemetryLogger = vscode.env.createTelemetryLogger(sender, {
      ignoreBuiltInCommonProperties: false,
    });
    context.subscriptions.push(telemetryLogger);
  }
}

function trackEvent(eventName, properties = {}) {
  try {
    if (telemetryLogger && typeof telemetryLogger.logUsage === "function") {
      telemetryLogger.logUsage(eventName, properties);
    }
  } catch (_) {}
}

function getAssetUrls(context) {
  const cssPath = path.join(context.extensionPath, "css", "rainbow-gradient-light.css");
  const jsPath = path.join(context.extensionPath, "js", "gradient-randomizer.js");
  return {
    cssPath,
    jsPath,
    cssUrl: overlay.toFileUrl(cssPath),
    jsUrl: overlay.toFileUrl(jsPath),
  };
}

function isGradientAssetUrl(url) {
  return (
    typeof url === "string" &&
    (url.includes("rainbow-gradient-") ||
      url.includes("gradient-randomizer.js") ||
      url.includes("gemini-star-gradient-") ||
      url.includes("gemini-gradient-randomizer.js"))
  );
}

/**
 * Built-in Zero-Dependency Workbench HTML Locator
 * Supports VSCode, Cursor, Windsurf, and Antigravity IDE across macOS, Linux, and Windows.
 */
function locateAllWorkbenchHtmls() {
  const roots = [];
  if (vscode.env && vscode.env.appRoot) {
    roots.push(path.join(vscode.env.appRoot, "out"));
    roots.push(vscode.env.appRoot);
  }
  if (require.main && require.main.filename) {
    roots.push(path.dirname(require.main.filename));
  }
  if (globalThis._VSCODE_FILE_ROOT) {
    roots.push(globalThis._VSCODE_FILE_ROOT);
  }

  return overlay.locateWorkbenchHtmls(roots);
}

function locateWorkbenchHtml() {
  const all = locateAllWorkbenchHtmls();
  return all[0] || null;
}

async function safeConfigUpdate(config, key, value) {
  try {
    await config.update(key, value, vscode.ConfigurationTarget.Global);
  } catch (_) {}
}

function readGlobalSettings(config) {
  const current = {};
  for (const key of Object.keys(OVERLAY_SETTINGS)) {
    const info = config.inspect(key);
    current[key] = info ? info.globalValue : undefined;
  }
  return current;
}

async function applyWorkbenchSettings(context, enable = true) {
  const { cssUrl, jsUrl } = getAssetUrls(context);
  const config = vscode.workspace.getConfiguration();
  const hasCustomCssExt = Boolean(
    vscode.extensions && vscode.extensions.getExtension("be5invis.vscode-custom-css")
  );
  const recorded = context.globalState.get(PREVIOUS_SETTINGS_KEY);

  if (enable) {
    // Older versions forced these settings without recording them, but did leave this one behind
    const overlayInfo = config.inspect("gradientThemes.autoEnableOverlay");
    const ours = !recorded && Boolean(overlayInfo && overlayInfo.globalValue === true);
    const plan = planEnable(readGlobalSettings(config), recorded || {}, ours);
    await context.globalState.update(PREVIOUS_SETTINGS_KEY, plan.previous);
    for (const [key, value] of Object.entries(plan.writes)) {
      await safeConfigUpdate(config, key, value);
    }
    await safeConfigUpdate(config, "gradientThemes.autoEnableOverlay", true);

    // Keep vscode_custom_css.imports synced only if Custom CSS Loader is installed
    if (hasCustomCssExt) {
      const existing = config.get("vscode_custom_css.imports") || [];
      const filtered = Array.isArray(existing) ? existing.filter((u) => !isGradientAssetUrl(u)) : [];
      await safeConfigUpdate(config, "vscode_custom_css.imports", [...filtered, cssUrl, jsUrl]);
    }
  } else {
    // Without a record (overlay enabled by an older version), clear what that version forced
    const previous =
      recorded || Object.fromEntries(Object.keys(OVERLAY_SETTINGS).map((key) => [key, {}]));
    for (const [key, value] of Object.entries(planRestore(readGlobalSettings(config), previous))) {
      await safeConfigUpdate(config, key, value);
    }
    await context.globalState.update(PREVIOUS_SETTINGS_KEY, undefined);
    await safeConfigUpdate(config, "gradientThemes.autoEnableOverlay", false);
    if (hasCustomCssExt) {
      const existing = config.get("vscode_custom_css.imports") || [];
      if (Array.isArray(existing) && existing.some(isGradientAssetUrl)) {
        const filtered = existing.filter((u) => !isGradientAssetUrl(u));
        await safeConfigUpdate(config, "vscode_custom_css.imports", filtered);
      }
    }
  }
}

/** Leave notes for uninstall.js, which runs after this extension is gone. */
function writeUninstallState(context, htmlPaths) {
  const file = path.join(context.extensionPath, STATE_FILE);
  try {
    if (!htmlPaths) {
      fs.rmSync(file, { force: true });
      return;
    }
    // <user data>/User/globalStorage/<extension id> → <user data>/User/settings.json
    const settingsPath = path.join(context.globalStorageUri.fsPath, "..", "..", "settings.json");
    const previousSettings = context.globalState.get(PREVIOUS_SETTINGS_KEY);
    fs.writeFileSync(file, JSON.stringify({ htmlPaths, settingsPath, previousSettings }), "utf8");
  } catch (err) {
    logLine(`[UninstallState] ${err.message}`);
  }
}

function logLine(line) {
  if (telemetryOutputChannel) telemetryOutputChannel.appendLine(line);
}

/**
 * Directly patches workbench.html without requiring any external extension.
 */
async function enableGradientOverlay(context, silent = false) {
  trackEvent("command.enableGradientOverlay", { silent });

  const targets = locateAllWorkbenchHtmls();
  if (targets.length === 0) {
    await applyWorkbenchSettings(context, true); // still lets the Custom CSS extension load it
    if (!silent) {
      vscode.window.showWarningMessage(
        "VSCode Gradient Themes: Could not locate workbench.html to inject the gradient mesh."
      );
    }
    return false;
  }

  try {
    const { block } = overlay.buildInjectionBlock(context.extensionPath);
    targets.forEach((htmlPath) => overlay.applyPatch(htmlPath, block));
    await applyWorkbenchSettings(context, true);
    writeUninstallState(context, targets);

    if (!silent) {
      const action = await vscode.window.showInformationMessage(
        "VSCode Gradient Themes is enabled! Reload window to apply.",
        "Reload Window"
      );
      if (action === "Reload Window") {
        await vscode.commands.executeCommand("workbench.action.reloadWindow");
      }
    }
    return true;
  } catch (err) {
    logLine(`[PatchError] Failed to patch workbench.html: ${err && err.message ? err.message : err}`);
    if (!silent) {
      vscode.window.showErrorMessage(
        `VSCode Gradient Themes: Permission required to update workbench.html (${err.message}).`
      );
    }
    return false;
  }
}

async function disableGradientOverlay(context) {
  trackEvent("command.disableGradientOverlay");
  const failed = [];
  for (const htmlPath of locateAllWorkbenchHtmls()) {
    try {
      overlay.removePatch(htmlPath);
    } catch (err) {
      failed.push(err.message);
      logLine(`[PatchError] Failed to restore ${htmlPath}: ${err.message}`);
    }
  }
  await applyWorkbenchSettings(context, false);
  if (failed.length > 0) {
    vscode.window.showErrorMessage(
      `VSCode Gradient Themes: Could not restore workbench.html (${failed[0]}).`
    );
    return;
  }
  writeUninstallState(context, null);

  const action = await vscode.window.showInformationMessage(
    "Gradient overlay removed and your editor settings restored. Reload window to apply.",
    "Reload Window"
  );
  if (action === "Reload Window") {
    await vscode.commands.executeCommand("workbench.action.reloadWindow");
  }
}

/**
 * Themes work without the overlay, so a silent failure looks like "the gradient is missing".
 * Say why once per version, and how to allow it.
 */
async function explainBlockedOverlay(context, hash) {
  if (context.globalState.get(BLOCKED_NOTICE_KEY) === hash) return;
  await context.globalState.update(BLOCKED_NOTICE_KEY, hash);

  const app = vscode.env.appName;
  const isMac = process.platform === "darwin";
  const fix = isMac
    ? `Turn on ${app} under System Settings > Privacy & Security > App Management, then try again.`
    : `${app} is installed somewhere your account can't change. Installing it for your user only fixes this.`;
  const choice = await vscode.window.showWarningMessage(
    `Gradient Themes couldn't add the color wash to ${app}. The themes still work. ${fix}`,
    ...(isMac ? ["Open System Settings"] : []),
    "Try Again",
    "Don't Use the Color Wash"
  );
  if (choice === "Open System Settings") {
    await vscode.env.openExternal(
      vscode.Uri.parse("x-apple.systempreferences:com.apple.preference.security?Privacy_AppBundles")
    );
    // Ask again next time, now that it may be allowed
    await context.globalState.update(BLOCKED_NOTICE_KEY, undefined);
  } else if (choice === "Try Again") {
    await enableGradientOverlay(context, false);
  } else if (choice === "Don't Use the Color Wash") {
    await vscode.workspace
      .getConfiguration("gradientThemes")
      .update("autoEnableOverlay", false, vscode.ConfigurationTarget.Global);
  }
}

function showReloadStatusBarPrompt(context) {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10000);
  item.text = "$(sparkle) Reload for Gradient";
  item.tooltip =
    "Gradient Themes refreshed after a VS Code update or install. Click to Reload Window.";
  item.command = "workbench.action.reloadWindow";
  item.show();
  context.subscriptions.push(item);
}

/**
 * Zero-Command Auto-Setup & Auto-Update on Startup:
 * - On fresh install or after a VSCode app update wipes workbench.html, automatically re-injects
 *   the 4-Color Gradient Mesh & 🎲 Randomizer into workbench.html and offers a 1-click "Reload Window".
 * - On extension updates, silently refreshes the inline CSS/JS hash inside workbench.html.
 */
async function autoSyncWorkbenchOnStartup(context) {
  try {
    const autoEnable = vscode.workspace
      .getConfiguration("gradientThemes")
      .get("autoEnableOverlay", true);
    if (!autoEnable) {
      return;
    }

    const targets = locateAllWorkbenchHtmls();
    if (targets.length === 0) {
      return;
    }

    const { hash } = overlay.buildInjectionBlock(context.extensionPath);
    const pages = targets.map((htmlPath) => fs.readFileSync(htmlPath, "utf8"));
    const hadPreviousPatch = pages.some(overlay.isPatched);

    // Already up-to-date with the exact current CSS + JS across all workbench HTMLs
    if (pages.every((html) => overlay.hasHash(html, hash))) {
      writeUninstallState(context, targets);
      studioLink.start();
      return;
    }

    const ok = await enableGradientOverlay(context, true);
    if (ok) {
      showReloadStatusBarPrompt(context);
      const promptMsg = hadPreviousPatch
        ? `Gradient Themes updated to v${EXTENSION_VERSION}. Reload window to apply.`
        : "Gradient Themes is ready! Reload window to apply.";
      const choice = await vscode.window.showInformationMessage(
        promptMsg,
        "Reload Window",
        "Disable Overlay"
      );
      if (choice === "Reload Window") {
        await vscode.commands.executeCommand("workbench.action.reloadWindow");
      } else if (choice === "Disable Overlay") {
        await disableGradientOverlay(context);
      }
    } else {
      await explainBlockedOverlay(context, hash);
    }
  } catch (err) {
    if (telemetryOutputChannel) {
      telemetryOutputChannel.appendLine(
        `[AutoSyncError] ${err && err.message ? err.message : err}`
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Themes
// ---------------------------------------------------------------------------

async function rollRandomTheme() {
  const config = vscode.workspace.getConfiguration();
  const current = config.get("workbench.colorTheme");
  // High contrast is something people choose on purpose, not a random pick
  const candidates = pkgJson.contributes.themes
    .filter((t) => !t.uiTheme.startsWith("hc") && t.label !== current)
    .map((t) => t.label);
  const picked = candidates[Math.floor(Math.random() * candidates.length)];
  trackEvent("command.rollRandomTheme", { picked });
  await config.update("workbench.colorTheme", picked, vscode.ConfigurationTarget.Global);
  vscode.window.setStatusBarMessage(`🎨 Theme: ${picked}`, 4000);
}

/** Light + dark pairs: the built-in ones, then themes the user saved from palettes. */
function getThemePairs() {
  const builtIn = pkgJson.contributes.themes;
  const shorten = (label) => label.replace(/^Gradient — /, "");
  const pairs = [];
  for (const light of builtIn.filter((t) => t.uiTheme === "vs")) {
    const dark = builtIn.find((t) => t.path === light.path.replace("-light-", "-dark-"));
    const lightName = shorten(light.label).replace(/ ?Light$/, "") || "Classic";
    const darkName = shorten(dark.label).replace(/ ?Dark$/, "") || "Classic";
    pairs.push({
      name: lightName === darkName ? lightName : `${lightName} & ${darkName}`,
      light: light.label,
      dark: dark.label,
    });
  }
  const midnight = builtIn.find((t) => t.path.includes("midnight"));
  pairs.push({ name: "Classic & Midnight", light: pairs[0].light, dark: midnight.label });

  for (const ext of vscode.extensions.all) {
    if (!ext.id.toLowerCase().startsWith(`${SAVED_THEME_PUBLISHER}.`)) continue;
    const themes = (ext.packageJSON.contributes && ext.packageJSON.contributes.themes) || [];
    if (themes.length === 2) {
      pairs.push({
        name: themes[0].label.replace(/ Light$/, ""),
        light: themes[0].label,
        dark: themes[1].label,
        saved: true,
      });
    }
  }
  return pairs;
}

async function matchSystemAppearance() {
  trackEvent("command.matchSystemAppearance");
  const picked = await vscode.window.showQuickPick(
    getThemePairs().map((pair) => ({
      label: pair.name,
      description: pair.saved ? "Your palette" : "",
      detail: `${pair.light}  /  ${pair.dark}`,
      pair,
    })),
    { title: "Follow the system's light and dark mode with…", matchOnDetail: true }
  );
  if (!picked) return;
  const config = vscode.workspace.getConfiguration();
  const global = vscode.ConfigurationTarget.Global;
  await config.update("workbench.preferredLightColorTheme", picked.pair.light, global);
  await config.update("workbench.preferredDarkColorTheme", picked.pair.dark, global);
  await config.update("window.autoDetectColorScheme", true, global);
}

/** Switch to one half of a pair, or to both when VS Code already follows the system. */
async function useThemePair({ light, dark }) {
  const config = vscode.workspace.getConfiguration();
  const global = vscode.ConfigurationTarget.Global;
  if (config.get("window.autoDetectColorScheme")) {
    await config.update("workbench.preferredLightColorTheme", light, global);
    await config.update("workbench.preferredDarkColorTheme", dark, global);
    return;
  }
  const { kind } = vscode.window.activeColorTheme;
  const { Light, HighContrastLight } = vscode.ColorThemeKind;
  await config.update("workbench.colorTheme", [Light, HighContrastLight].includes(kind) ? light : dark, global);
}

// ---------------------------------------------------------------------------
// Palettes: save as a theme, pin to a project
// ---------------------------------------------------------------------------

/** Ask for a palette: one from the list, or a pasted share code, Coolors link or 4 hex colors. */
function askForPalette(context, title) {
  const library = context.globalState.get(LIBRARY_KEY) || {};
  const toHex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
  const customs = (library.customs || []).map((p) => ({ name: p.name, stops: p.stops.map(toHex) }));
  const toItem = (palette) => ({ label: palette.name, description: palette.stops.join(" "), palette });
  const items = [...customs, ...loadCuratedPalettes(context.extensionPath)].map(toItem);

  return new Promise((resolve) => {
    const pick = vscode.window.createQuickPick();
    pick.title = title;
    pick.placeholder = "Choose a palette, or paste a share code or 4 hex colors";
    pick.items = items;
    pick.onDidChangeValue((value) => {
      const pasted = parsePalette(value);
      pick.items = pasted ? [{ ...toItem(pasted), alwaysShow: true }, ...items] : items;
    });
    pick.onDidAccept(() => {
      resolve(pick.selectedItems[0] && pick.selectedItems[0].palette);
      pick.hide();
    });
    pick.onDidHide(() => {
      resolve(undefined);
      pick.dispose();
    });
    pick.show();
  });
}

/** Messages come from outside this file, so check them before use. */
function isPalette(value) {
  return Boolean(
    value &&
      typeof value.name === "string" &&
      Array.isArray(value.stops) &&
      value.stops.length === 4 &&
      value.stops.every((s) => /^#[0-9A-F]{6}$/i.test(s))
  );
}

async function savePaletteAsTheme(context, given) {
  trackEvent("command.savePaletteAsTheme");
  const palette = given || (await askForPalette(context, "Save a palette as a theme"));
  if (!palette) return;
  const name = await vscode.window.showInputBox({
    title: "Save as Theme",
    prompt: "Creates a light and a dark theme with this name",
    value: palette.name,
    validateInput: (value) => (value.trim() ? undefined : "Give the theme a name"),
  });
  if (!name) return;

  const label = name.trim().slice(0, 60);
  // Minutes since 2026, so saving again under the same name counts as an update
  const build = Math.max(0, Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 60000));
  const made = buildThemeExtension({ name: label, stops: palette.stops }, `1.0.${build}`);
  // A plain file: address; VS Code refuses to install from globalStorageUri's own scheme
  const file = vscode.Uri.file(path.join(context.globalStorageUri.fsPath, made.fileName));
  try {
    await vscode.workspace.fs.createDirectory(context.globalStorageUri);
    await vscode.workspace.fs.writeFile(file, made.vsix);
    await vscode.commands.executeCommand("workbench.extensions.installExtension", file);
  } catch (err) {
    const reason = (err && err.message) || err;
    logLine(`[SaveTheme] ${reason}`);
    vscode.window.showErrorMessage(`Could not install the theme: ${reason}`);
    return;
  }

  const choice = await vscode.window.showInformationMessage(
    `Saved “${label}” as a light and a dark theme.`,
    "Use It",
    "Export File…"
  );
  if (choice === "Use It") {
    await useThemePair(made.labels);
  } else if (choice === "Export File…") {
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(os.homedir(), made.fileName)),
      filters: { "VS Code Extension": ["vsix"] },
    });
    if (target) await vscode.workspace.fs.copy(file, target, { overwrite: true });
  }
}

async function setProjectPalette(code) {
  if (!vscode.workspace.workspaceFolders) {
    vscode.window.showWarningMessage("Open a folder first, then pin a palette to it.");
    return;
  }
  try {
    await vscode.workspace
      .getConfiguration("gradientThemes")
      .update("projectPalette", code, vscode.ConfigurationTarget.Workspace);
  } catch (err) {
    vscode.window.showErrorMessage(`Could not save the project palette: ${err.message}`);
  }
}

async function pinProjectPalette(context, given) {
  trackEvent("command.pinProjectPalette");
  const palette = given || (await askForPalette(context, "Pin a palette to this project"));
  if (!palette) return;
  const builtIn = loadCuratedPalettes(context.extensionPath).find(
    (p) => p.name === palette.name && p.stops.join() === palette.stops.join()
  );
  // Teammates have the built-in palettes, so a name is enough; anything else needs its colors
  await setProjectPalette(builtIn ? builtIn.name : encodeShareCode(palette));
}

// ---------------------------------------------------------------------------
// Studio link
// ---------------------------------------------------------------------------

let studioLink = null;

const STUDIO_COMMANDS = {
  openStudio: "openStudio",
  randomPalette: "roll",
  previousPalette: "previous",
  swapCorners: "rotate",
  toggleOverlay: "toggleOverlay",
  toggleBreathing: "breathe",
  toggleSeamless: "seamless",
  toggleSyntaxMode: "syntaxMode",
  increaseStrength: "strengthUp",
  decreaseStrength: "strengthDown",
};

function createStudioLink(context) {
  context.globalState.setKeysForSync([LIBRARY_KEY]);
  const config = () => vscode.workspace.getConfiguration("gradientThemes");
  const link = new StudioLink(
    () => ({
      project: config().get("projectPalette", ""),
      library: config().get("syncPalettes", true) ? context.globalState.get(LIBRARY_KEY) || {} : null,
    }),
    async (message) => {
      if (message.type === "saveTheme" && isPalette(message.palette)) {
        await savePaletteAsTheme(context, message.palette);
      } else if (message.type === "pin" && isPalette(message.palette)) {
        await pinProjectPalette(context, message.palette);
      } else if (message.type === "unpin") {
        await setProjectPalette(undefined);
      } else if (message.type === "library" && message.library && config().get("syncPalettes", true)) {
        await context.globalState.update(LIBRARY_KEY, message.library);
        link.publish();
      }
    }
  );
  context.subscriptions.push(
    link,
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration("gradientThemes.projectPalette") ||
        e.affectsConfiguration("gradientThemes.syncPalettes")
      ) {
        link.publish();
      }
    })
  );
  return link;
}

async function runStudioAction(context, action) {
  if (studioLink.live) {
    studioLink.run(action);
    return;
  }
  const choice = await vscode.window.showInformationMessage(
    "The Gradient Studio needs the gradient overlay, which isn't running in this window.",
    "Enable Overlay"
  );
  if (choice === "Enable Overlay") await enableGradientOverlay(context, false);
}

function openPreviewPanel(context) {
  trackEvent("command.openPreview");
  const panel = vscode.window.createWebviewPanel(
    "gradientThemesPreview",
    "VSCode Gradient Themes Studio & Preview",
    vscode.ViewColumn.One,
    { enableScripts: true }
  );
  const htmlPath = path.join(context.extensionPath, "theme_preview.html");
  if (fs.existsSync(htmlPath)) {
    panel.webview.html = fs.readFileSync(htmlPath, "utf8");
  } else {
    panel.webview.html = "<html><body><h2>VSCode Gradient Themes</h2></body></html>";
  }

  panel.webview.onDidReceiveMessage(
    async (msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "copyCliCommand" && msg.command) {
        await vscode.env.clipboard.writeText(String(msg.command));
        vscode.window.showInformationMessage(
          `📋 Copied to clipboard: ${msg.command}`
        );
      } else if (msg.type === "rollTheme") {
        await rollRandomTheme();
      }
    },
    undefined,
    context.subscriptions
  );
}

async function openGitHubRepository() {
  trackEvent("github.openRepo");
  await vscode.env.openExternal(vscode.Uri.parse(GITHUB_REPO_URL));
}

async function openGitHubReportIssue() {
  trackEvent("github.reportIssue");
  const config = vscode.workspace.getConfiguration();
  const activeThemeName = config.get("workbench.colorTheme", "Default");
  const htmlPath = locateWorkbenchHtml();
  let overlayPatched = false;
  if (htmlPath) {
    try {
      overlayPatched = overlay.isPatched(fs.readFileSync(htmlPath, "utf8"));
    } catch (_) {}
  }

  const title = encodeURIComponent("[Bug / Feature]: ");
  const bodyLines = [
    "### Describe the issue or feature request",
    "",
    "",
    "### Steps to reproduce (if applicable)",
    "1. ",
    "2. ",
    "",
    "### Diagnostics",
    `- **Extension**: \`${EXTENSION_ID}\` v${EXTENSION_VERSION}`,
    `- **IDE**: ${vscode.env.appName} (${vscode.version})`,
    `- **OS**: ${process.platform} (${os.release()}, ${process.arch})`,
    `- **Active Color Theme**: \`${activeThemeName}\``,
    `- **Rainbow Overlay & Randomizer**: \`${overlayPatched ? "Enabled (Built-in Engine)" : "Disabled"}\``,
  ];
  const body = encodeURIComponent(bodyLines.join("\n"));
  const issueUrl = `${GITHUB_ISSUES_URL}/new?title=${title}&body=${body}`;
  await vscode.env.openExternal(vscode.Uri.parse(issueUrl));
}

function fetchMarketplaceStats() {
  return new Promise((resolve) => {
    const payload = JSON.stringify({
      filters: [
        {
          criteria: [{ filterType: 7, value: EXTENSION_ID }],
        },
      ],
      flags: 914,
    });
    const req = https.request(
      {
        hostname: "marketplace.visualstudio.com",
        path: "/_apis/public/gallery/extensionquery",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json;api-version=3.0-preview.1",
          "Content-Length": Buffer.byteLength(payload),
        },
        timeout: 5000,
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(raw);
            const ext =
              parsed &&
              parsed.results &&
              parsed.results[0] &&
              parsed.results[0].extensions &&
              parsed.results[0].extensions[0];
            if (!ext) {
              resolve(null);
              return;
            }
            const statsMap = {};
            for (const s of ext.statistics || []) {
              statsMap[s.statisticName] = s.value;
            }
            const latestVer =
              ext.versions && ext.versions[0] ? ext.versions[0].version : EXTENSION_VERSION;
            resolve({
              version: latestVer,
              install: statsMap.install || 0,
              downloadCount: statsMap.downloadCount || 0,
              updateCount: statsMap.updateCount || 0,
              averagerating: statsMap.averagerating || 0,
              ratingcount: statsMap.ratingcount || 0,
            });
          } catch (_) {
            resolve(null);
          }
        });
      }
    );
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.write(payload);
    req.end();
  });
}

function fetchGitHubRepoStats() {
  return new Promise((resolve) => {
    const req = https.request(
      {
        hostname: "api.github.com",
        path: "/repos/iamqazolp/vscode-gradient-themes",
        method: "GET",
        headers: {
          "User-Agent": "vscode-gradient-themes-vsix",
          Accept: "application/vnd.github+json",
        },
        timeout: 5000,
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed.stargazers_count !== "number") {
              resolve(null);
              return;
            }
            resolve({
              stars: parsed.stargazers_count || 0,
              forks: parsed.forks_count || 0,
              openIssues: parsed.open_issues_count || 0,
            });
          } catch (_) {
            resolve(null);
          }
        });
      }
    );
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.end();
  });
}

async function showTelemetryAndMarketplaceStats() {
  trackEvent("command.showTelemetryStats");
  const [mkt, gh] = await Promise.all([fetchMarketplaceStats(), fetchGitHubRepoStats()]);
  const cfgTelemetry = vscode.workspace
    .getConfiguration("gradientThemes")
    .get("telemetry", true);

  const authorStatus = isAuthorEnvironment
    ? "EXCLUDED (Author machine detected — 0 events sent from your machine)"
    : cfgTelemetry && vscode.env.isTelemetryEnabled
    ? "ENABLED (Anonymous usage events active)"
    : "DISABLED (Opted out via settings)";

  const totalAcquisitions = mkt ? (mkt.install || 0) + (mkt.downloadCount || 0) : null;
  const lines = [
    `# VSCode Gradient Themes — Telemetry & Marketplace Report`,
    ``,
    `- **Extension**: \`${EXTENSION_ID}\` (local \`v${EXTENSION_VERSION}\`${mkt ? `, Marketplace \`v${mkt.version}\`` : ""})`,
    `- **Your Telemetry Status**: **${authorStatus}**`,
    `- **Repository**: ${GITHUB_REPO_URL}`,
    gh
      ? `- **GitHub Stats**: ⭐ **${gh.stars}** stars · 🍴 **${gh.forks}** forks · 🐛 **${gh.openIssues}** open issues`
      : `- **GitHub Stats**: *(offline or rate-limited)*`,
    ``,
    `## 📊 VSCode Marketplace Breakdown`,
    mkt
      ? [
          `| Metric | Count | What It Actually Measures |`,
          `| :--- | :---: | :--- |`,
          `| **In-App Installs (\`install\`)** | **${mkt.install}** | Users clicking **Install** inside VSCode / Cursor / Antigravity Extensions view |`,
          `| **Direct VSIX Downloads (\`downloadCount\`)** | **${mkt.downloadCount}** | Direct \`.vsix\` HTTP downloads (automated VSIX mirrors, security scanners like Socket/Snyk, & web downloads) |`,
          `| **Extension Updates (\`updateCount\`)** | **${mkt.updateCount}** | Automatic or manual version upgrades from an earlier release |`,
          `| **Total Acquisitions (\`install + downloadCount\`)** | **${totalAcquisitions}** | Combined headline number shown on the VSCode Publisher Dashboard |`,
        ].join("\n")
      : `*(Extension not yet indexed on marketplace.visualstudio.com or offline)*`,
    ``,
    `> [!NOTE]`,
    `> **Why does the Publisher Dashboard show ~30–40 Downloads/Acquisitions right after publishing?**`,
    `> Every time you publish a new version (\`1.0.0\`, \`1.2.0\`), public VSIX mirror registries, open-source archivers, and automated extension security scanners download the \`.vsix\` package (~8–10 automated pulls per version) to index and scan it. Microsoft's Publisher Dashboard adds \`install + downloadCount\` together into "Acquisitions", whereas **In-App Installs (\`install\`)** tracks real human installations from inside the IDE.`,
  ];

  const channel = vscode.window.createOutputChannel("Gradient Themes Telemetry & Stats", "markdown");
  channel.clear();
  channel.appendLine(lines.join("\n"));
  channel.show(true);

  const summaryMsg = mkt
    ? `Marketplace v${mkt.version}: ${mkt.install} In-App Installs · ${mkt.downloadCount} VSIX Mirrors/Downloads (${totalAcquisitions} Total) · Author Telemetry: ${
        isAuthorEnvironment ? "EXCLUDED" : "Active"
      }`
    : `Author Telemetry: ${isAuthorEnvironment ? "EXCLUDED (Author machine)" : "Active"}`;

  const action = await vscode.window.showInformationMessage(
    summaryMsg,
    "Open GitHub Repo",
    "Open Marketplace Page"
  );
  if (action === "Open GitHub Repo") {
    await openGitHubRepository();
  } else if (action === "Open Marketplace Page") {
    await vscode.env.openExternal(vscode.Uri.parse(MARKETPLACE_URL));
  }
}

function activate(context) {
  initTelemetry(context);
  trackEvent("extension.activate");
  studioLink = createStudioLink(context);
  autoSyncWorkbenchOnStartup(context);

  context.subscriptions.push(
    vscode.commands.registerCommand("gradientThemes.enableGradientOverlay", () =>
      enableGradientOverlay(context, false)
    ),
    vscode.commands.registerCommand("gradientThemes.disableGradientOverlay", () =>
      disableGradientOverlay(context)
    ),
    vscode.commands.registerCommand("gradientThemes.rollRandomTheme", () =>
      rollRandomTheme()
    ),
    vscode.commands.registerCommand("gradientThemes.matchSystemAppearance", () =>
      matchSystemAppearance()
    ),
    vscode.commands.registerCommand("gradientThemes.savePaletteAsTheme", () =>
      savePaletteAsTheme(context)
    ),
    vscode.commands.registerCommand("gradientThemes.pinProjectPalette", () =>
      pinProjectPalette(context)
    ),
    vscode.commands.registerCommand("gradientThemes.unpinProjectPalette", () =>
      setProjectPalette(undefined)
    ),
    ...Object.entries(STUDIO_COMMANDS).map(([name, action]) =>
      vscode.commands.registerCommand(`gradientThemes.${name}`, () => runStudioAction(context, action))
    ),
    vscode.commands.registerCommand("gradientThemes.openPreview", () =>
      openPreviewPanel(context)
    ),
    vscode.commands.registerCommand("gradientThemes.openGitHub", () =>
      openGitHubRepository()
    ),
    vscode.commands.registerCommand("gradientThemes.reportIssue", () =>
      openGitHubReportIssue()
    ),
    vscode.commands.registerCommand("gradientThemes.showTelemetryStats", () =>
      showTelemetryAndMarketplaceStats()
    )
  );
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
};
