"use strict";

/**
 * Builds complete VS Code color themes from a palette of named color roles.
 *
 * `build_themes.py` runs this file as a CLI (JSON in, JSON out) for the built-in themes, and the
 * extension calls it at runtime for "Save Palette as Theme", so both always produce the same theme.
 */

const { lerpHex, multiStopLerp, contrast, ensureContrast, hexToOklch, oklch } = require("./color");
const { ansiRoles, rolesFromPalette } = require("./palette-roles");

const CLEAR = "#00000000";

/** Added / removed / changed colors. Themes can override these (see the colorblind pair). */
const statusColors = (light) => ({
  error: light ? "#C93B3B" : "#F87171",
  removed: light ? "#DC2626" : "#F87171",
  removed_text: light ? "#B91C1C" : "#F87171",
  removed_fill: light ? "#dc2626" : "#f85149",
  added: light ? "#16A34A" : "#4ADE80",
  added_text: light ? "#15803D" : "#4ADE80",
  added_fill: light ? "#16a34a" : "#2ea043",
  modified: light ? "#2563EB" : "#60A5FA",
});

/** Pick a button fill and label that read clearly together, staying close to the accent color. */
function buttonRoles(p, light, target) {
  if (contrast(p.blue_accent, p.badge_fg) >= target) {
    return { button_bg: p.blue_accent, button_fg: p.badge_fg };
  }
  if (!light) {
    const [, c, h] = hexToOklch(p.blue_accent);
    const ink = oklch(0.17, Math.min(c, 0.04), h);
    if (contrast(p.blue_accent, ink) >= target) return { button_bg: p.blue_accent, button_fg: ink };
  }
  return { button_bg: ensureContrast(p.blue_accent, [p.badge_fg], target, false), button_fg: p.badge_fg };
}

/**
 * Raise any text color that is too faint for its background. Comments aim for 5.5:1 rather than
 * the WCAG AA minimum of 4.5:1 because the gradient overlay takes some contrast away. Line numbers
 * stay quieter on purpose.
 */
function withLegibleText(p, light, canvas, gutter, surfaces) {
  const min = p.high_contrast ? 7 : 4.5;
  const out = { ...p };
  const raise = (key, on, target) => {
    if (p[key]) out[key] = ensureContrast(p[key], on, target, !light);
  };
  for (const key of ["comment", "fg_dim"]) {
    raise(key, surfaces, min);
    out[key] = ensureContrast(out[key], [canvas], Math.max(min, 5.5), !light);
  }
  raise("line_num", [gutter], p.high_contrast ? 7 : 4);
  raise("fg_muted", surfaces, min);
  for (const key of Object.keys(p)) {
    const isCode = /^(red_star|orange_blend|yellow_star|green_star|teal_blend|blue_star|prop_blue|purple_blend|docstring)$/;
    if (isCode.test(key)) raise(key, [canvas], min);
  }
  const { button_bg, button_fg } = buttonRoles(p, light, min);
  const darkLabel = contrast(button_fg, "#000000") < contrast(button_fg, "#FFFFFF");
  const [l, c, h] = hexToOklch(button_bg);
  return {
    ...out,
    button_bg,
    button_fg,
    button_hover: oklch(l + (darkLabel ? 0.05 : -0.05), c, h),
    focus: ensureContrast(p.blue_accent, surfaces, 3, !light),
  };
}

/**
 * Terminal programs use red for errors and green for success, so those must look red and green.
 * Themes built around one color (Glacier, Matcha, ...) have no such code colors to borrow.
 */
function withTerminalColors(p, light, surfaces) {
  const near = (hex, hue) => Math.abs(((hexToOklch(hex)[2] - hue + 540) % 360) - 180) < 30;
  const own = {
    ansi_red: p.red_star,
    ansi_green: p.green_star,
    ansi_yellow: p.yellow_star,
    ansi_blue: p.blue_star,
    ansi_magenta: p.purple_blend,
    ansi_cyan: p.teal_blend,
    ansi_bright_red: p.red_star,
    ansi_bright_green: p.green_star,
    ansi_bright_yellow: p.orange_blend,
    ansi_bright_blue: p.blue_star,
    ansi_bright_magenta: p.purple_blend,
    ansi_bright_cyan: p.teal_blend,
  };
  const usable = p.ansi_red || (near(p.red_star, 25) && near(p.green_star, 148));
  return { ...(usable ? own : ansiRoles(surfaces, light, 0.11)), ...p };
}

/** High contrast themes need every region outlined, because backgrounds alone don't separate them. */
function outlineEverything(colors, p) {
  for (const key of Object.keys(colors)) {
    if (/border|outline/i.test(key) && colors[key] === CLEAR) colors[key] = p.outline;
  }
  Object.assign(colors, {
    contrastBorder: p.outline,
    contrastActiveBorder: p.outline_active,
    focusBorder: p.outline_active,
    "list.focusOutline": p.outline_active,
    "list.focusAndSelectionOutline": p.outline_active,
    "editor.lineHighlightBorder": p.outline,
    "editorOverviewRuler.border": p.outline,
  });
}

function buildTheme(name, type, roles, overrides) {
  const light = type === "light";
  const stops = roles.gradient_stops;

  // 8-step progression from the window edge (t=0) to the editor canvas (t=1)
  let step0 = multiStopLerp(stops, 0.0, "E6"); // Activity Bar & Title Bar
  let step1 = multiStopLerp(stops, 0.22, "E6"); // Sidebar & Tab Strip
  let step2 = multiStopLerp(stops, 0.42, "EE"); // Sidebar Header & Breadcrumbs
  let step3Opaque = multiStopLerp(stops, 0.6); // Sticky Scroll (opaque so text never bleeds through)
  let step3 = multiStopLerp(stops, 0.6, "EE"); // Editor Gutter
  let step4 = multiStopLerp(stops, 0.85); // Main Editor Canvas
  let step5 = multiStopLerp(stops, 0.72, "E6"); // Minimap & Bottom Terminal Panel
  let step6 = multiStopLerp(stops, 0.95); // Elevated Widgets & Popups
  let step7 = multiStopLerp(stops, 0.15, "E6"); // Status Bar

  // Highlights are mixed from the tinted surfaces even when the canvas itself is pure white
  const tint1 = step1;
  const tint4 = step4;
  const white = roles.pure_white_canvas;
  if (white) {
    step0 = step1 = step5 = step7 = "#FFFFFFE6";
    step2 = step3 = "#FFFFFFEE";
    step3Opaque = step4 = step6 = "#FFFFFF";
  }

  const surfaces = [step0, step1, step2, step3Opaque, step4, step5, step6, step7];
  const legible = withLegibleText(roles, light, step4, step3Opaque, surfaces);
  const p = withTerminalColors(legible, light, surfaces);
  const status = { ...statusColors(light), ...roles.status };

  const indentGuide = lerpHex(p.fg_dim, tint4, 0.72);
  const indentGuideActive = lerpHex(p.fg_muted, tint4, 0.4);
  const listActive = lerpHex(tint1, p.blue_accent, 0.16);
  const listInactive = lerpHex(tint1, p.blue_accent, 0.1);
  const listHover = white ? "#F5F7FA" : lerpHex(step1, step4, 0.45);
  const stickyHover = white ? "#F5F7FA" : lerpHex(step3Opaque, step1, 0.35);
  const lineHighlight = white ? "#F0F4F266" : lerpHex(step4, step1, 0.35, "66");

  const theme = {
    name,
    type,
    semanticHighlighting: true,
    colors: {
      // Base & Window
      focusBorder: p.focus,
      // Rows already show selection with a fill; the ring appears for keyboard focus only
      "list.focusOutline": p.focus,
      "list.focusAndSelectionOutline": CLEAR,
      contrastBorder: CLEAR,
      foreground: p.fg,
      descriptionForeground: p.fg_muted,
      errorForeground: status.error,
      "widget.shadow": CLEAR,
      "selection.background": p.selection,
      "icon.foreground": p.fg_muted,
      "sash.hoverBorder": p.blue_star,

      // VSCode 2026 Modern UI / Floating Panels tokens
      "surface.background": step1,
      "surface.border": CLEAR,
      "modernUI.shellBackground": step0,
      "modernPanel.border": CLEAR,
      "modernActivityBar.border": CLEAR,
      "modernEditorTab.activeBackground": step4,
      "modernEditorTab.inactiveBackground": step1,
      "modernTab.activeBackground": step4,
      "chat.list.background": step1,

      // Title Bar & Activity Bar
      "titleBar.activeBackground": step0,
      "titleBar.activeForeground": p.fg,
      "titleBar.inactiveBackground": step0,
      "titleBar.inactiveForeground": p.fg_dim,
      "titleBar.border": CLEAR,
      "commandCenter.background": step2,
      "commandCenter.activeBackground": step4,
      "commandCenter.foreground": p.fg,
      "commandCenter.activeForeground": p.fg,
      "commandCenter.border": CLEAR,

      "activityBar.background": step0,
      "activityBar.foreground": p.fg,
      "activityBar.inactiveForeground": p.fg_dim,
      "activityBar.border": CLEAR,
      "activityBarBadge.background": p.button_bg,
      "activityBarBadge.foreground": p.button_fg,
      "activityBar.activeBorder": p.blue_accent,
      "activityBar.activeBackground": step1,

      // Side Bar
      "sideBar.background": step1,
      "sideBar.foreground": p.fg,
      "sideBar.border": CLEAR,
      "sideBarTitle.foreground": p.fg,
      "sideBarSectionHeader.background": step2,
      "sideBarSectionHeader.foreground": p.fg_muted,
      "sideBarSectionHeader.border": CLEAR,

      // Lists & Trees
      "list.activeSelectionBackground": listActive,
      "list.activeSelectionForeground": p.fg,
      "list.activeSelectionIconForeground": p.blue_accent,
      "list.inactiveSelectionBackground": listInactive,
      "list.inactiveSelectionForeground": p.fg,
      "list.hoverBackground": listHover,
      "list.hoverForeground": p.fg,
      "list.focusBackground": step2,
      "list.highlightForeground": p.blue_accent,
      "tree.indentGuidesStroke": indentGuide,

      // Editor Group & Tabs
      "editorGroup.border": CLEAR,
      "editorGroupHeader.tabsBackground": step1,
      "editorGroupHeader.tabsBorder": CLEAR,
      "tab.activeBackground": step4,
      "tab.activeForeground": p.fg,
      "tab.activeBorderTop": p.blue_accent,
      "tab.activeBorder": CLEAR,
      "tab.inactiveBackground": step1,
      "tab.inactiveForeground": p.fg_muted,
      "tab.hoverBackground": step2,
      "tab.hoverForeground": p.fg,
      "tab.border": CLEAR,
      "tab.unfocusedActiveBorderTop": CLEAR,

      // Breadcrumbs
      "breadcrumb.background": step2,
      "breadcrumb.foreground": p.fg_muted,
      "breadcrumb.focusForeground": p.fg,
      "breadcrumb.activeSelectionForeground": p.fg,

      // Sticky Scroll & Gutter (Opaque Sticky Scroll so code underneath never overlaps!)
      "editorStickyScroll.background": step3Opaque,
      "editorStickyScrollHover.background": stickyHover,
      "editorStickyScroll.border": CLEAR,
      "editorGutter.background": step3,
      "editorGutter.modifiedBackground": status.modified,
      "editorGutter.addedBackground": status.added,
      "editorGutter.deletedBackground": status.removed,

      // Main Editor Canvas (Crisp, calm, high-contrast surface for code reviewing)
      "editor.background": step4,
      "editor.foreground": p.fg,
      "editorLineNumber.foreground": p.line_num,
      "editorLineNumber.activeForeground": p.fg,
      "editorCursor.foreground": p.blue_accent,
      "editorCursor.background": step4,
      "editor.selectionBackground": p.selection,
      "editor.inactiveSelectionBackground": p.selection_inactive,
      "editor.selectionHighlightBackground": p.selection_highlight,
      "editor.wordHighlightBackground": p.word_highlight,
      "editor.wordHighlightStrongBackground": p.word_highlight_strong,
      "editor.findMatchBackground": p.find_match,
      "editor.findMatchHighlightBackground": p.find_match_highlight,
      "editor.findMatchBorder": p.blue_accent,
      "editor.lineHighlightBackground": lineHighlight,
      "editor.lineHighlightBorder": CLEAR,
      "editorWhitespace.foreground": indentGuide,
      "editorRuler.foreground": indentGuide,
      "editorBracketMatch.background": p.selection_highlight,
      "editorBracketMatch.border": p.blue_accent,

      // Subtle, Uniform Frost Indent Guides (No rainbow clutter!)
      "editorIndentGuide.background1": indentGuide,
      "editorIndentGuide.background2": indentGuide,
      "editorIndentGuide.background3": indentGuide,
      "editorIndentGuide.background4": indentGuide,
      "editorIndentGuide.background5": indentGuide,
      "editorIndentGuide.background6": indentGuide,
      "editorIndentGuide.activeBackground1": indentGuideActive,
      "editorIndentGuide.activeBackground2": indentGuideActive,
      "editorIndentGuide.activeBackground3": indentGuideActive,
      "editorIndentGuide.activeBackground4": indentGuideActive,
      "editorIndentGuide.activeBackground5": indentGuideActive,
      "editorIndentGuide.activeBackground6": indentGuideActive,

      // Calm Tonal Bracket Pair Colorization (Muted slate tones instead of 6-color rainbow)
      "editorBracketHighlight.foreground1": p.fg_muted,
      "editorBracketHighlight.foreground2": p.blue_star,
      "editorBracketHighlight.foreground3": p.teal_blend,
      "editorBracketHighlight.foreground4": p.fg_muted,
      "editorBracketHighlight.foreground5": p.blue_star,
      "editorBracketHighlight.foreground6": p.teal_blend,
      "editorBracketHighlight.unexpectedBracket.foreground": status.removed,

      // Minimap & Bottom Terminal Panel
      "minimap.background": step5.slice(0, 7), // Opaque, so the overlay can cancel it out exactly
      "minimap.selectionHighlight": p.selection,
      "minimap.findMatchHighlight": p.find_match,
      "editorOverviewRuler.border": CLEAR,
      "editorOverviewRuler.background": step5,

      "panel.background": step5,
      "panel.border": CLEAR,
      "panelSectionHeader.background": step4,
      "panelTitle.activeBorder": p.blue_accent,
      "panelTitle.activeForeground": p.fg,
      "panelTitle.inactiveForeground": p.fg_muted,

      // Gradient Integrated Terminal (High-contrast text & clean ANSI colors)
      // Use 6-digit RRGGBB + "00" alpha (8 hex digits total) so xterm.js keeps allowTransparency=true
      // while computing selection contrast against RRGGBB instead of #000000 black!
      "terminal.background": `${step5.slice(0, 7)}00`,
      "terminal.border": CLEAR,
      "terminal.foreground": p.fg,
      "terminal.selectionBackground": p.selection,
      "terminal.inactiveSelectionBackground": p.selection_inactive,
      "terminal.findMatchBackground": p.find_match,
      "terminal.findMatchBorder": p.blue_accent,
      "terminal.findMatchHighlightBackground": p.find_match_highlight,
      "terminal.hoverHighlightBackground": p.word_highlight,
      "terminal.tab.activeBorder": p.blue_accent,
      "terminalCursor.foreground": p.blue_accent,
      "terminalCursor.background": step4,
      "terminalCommandDecoration.defaultBackground": p.fg_dim,
      "terminalCommandDecoration.successBackground": status.added,
      "terminalCommandDecoration.errorBackground": status.removed,
      "terminalOverviewRuler.cursorForeground": p.blue_accent,
      "terminalOverviewRuler.findMatchForeground": p.find_match,
      "terminalOverviewRuler.border": CLEAR,
      "terminalStickyScroll.background": step3Opaque,
      "terminalStickyScroll.border": CLEAR,
      "terminalStickyScrollHover.background": step2,
      "terminal.ansiBlack": p.ansi_black,
      "terminal.ansiRed": p.ansi_red,
      "terminal.ansiGreen": p.ansi_green,
      "terminal.ansiYellow": p.ansi_yellow,
      "terminal.ansiBlue": p.ansi_blue,
      "terminal.ansiMagenta": p.ansi_magenta,
      "terminal.ansiCyan": p.ansi_cyan,
      "terminal.ansiWhite": p.ansi_white,
      "terminal.ansiBrightBlack": p.fg_dim,
      "terminal.ansiBrightRed": p.ansi_bright_red,
      "terminal.ansiBrightGreen": p.ansi_bright_green,
      "terminal.ansiBrightYellow": p.ansi_bright_yellow,
      "terminal.ansiBrightBlue": p.ansi_bright_blue,
      "terminal.ansiBrightMagenta": p.ansi_bright_magenta,
      "terminal.ansiBrightCyan": p.ansi_bright_cyan,
      "terminal.ansiBrightWhite": p.fg,

      // Status Bar
      "statusBar.background": step7,
      "statusBar.foreground": p.fg,
      "statusBar.border": CLEAR,
      "statusBar.debuggingBackground": p.button_bg,
      "statusBar.debuggingForeground": p.button_fg,
      "statusBar.noFolderBackground": step7,
      "statusBarItem.remoteBackground": p.button_bg,
      "statusBarItem.remoteForeground": p.button_fg,

      // Editor Widgets, Inputs & Dropdowns
      "editorWidget.background": step6,
      "editorWidget.foreground": p.fg,
      "editorWidget.border": indentGuide,
      "editorSuggestWidget.background": step6,
      "editorSuggestWidget.border": indentGuide,
      "editorSuggestWidget.foreground": p.fg,
      "editorSuggestWidget.highlightForeground": p.blue_accent,
      "editorSuggestWidget.selectedBackground": step2,
      "editorHoverWidget.background": step6,
      "editorHoverWidget.border": indentGuide,
      "peekView.border": p.blue_accent,
      "peekViewEditor.background": step4,
      "peekViewEditor.matchHighlightBackground": p.find_match_highlight,
      "peekViewResult.background": step2,
      "peekViewTitle.background": step1,

      // Crystal-Clear Code Review & Git Diff Highlights
      "diffEditor.insertedTextBackground": status.added_fill + (light ? "24" : "30"),
      "diffEditor.removedTextBackground": status.removed_fill + (light ? "22" : "30"),
      "diffEditor.insertedLineBackground": status.added_fill + (light ? "12" : "18"),
      "diffEditor.removedLineBackground": status.removed_fill + (light ? "12" : "18"),

      "input.background": step4,
      "input.foreground": p.fg,
      "input.border": indentGuide,
      "input.placeholderForeground": p.fg_dim,
      "inputOption.activeBorder": p.blue_accent,
      "inputOption.activeBackground": p.selection_highlight,
      "dropdown.background": step4,
      "dropdown.foreground": p.fg,
      "dropdown.border": indentGuide,
      "button.background": p.button_bg,
      "button.foreground": p.button_fg,
      "button.hoverBackground": p.button_hover,
      "button.secondaryBackground": step2,
      "button.secondaryForeground": p.fg,
      "badge.background": p.button_bg,
      "badge.foreground": p.button_fg,

      // Welcome Page & Walkthroughs
      "welcomePage.background": CLEAR,
      "welcomePage.tileBackground": lerpHex(step4, step1, 0.30, "40"),
      "welcomePage.tileHoverBackground": lerpHex(step4, p.blue_accent, 0.20, "55"),
      "welcomePage.tileBorder": CLEAR,
      "welcomePage.progress.background": step1,
      "welcomePage.progress.foreground": p.blue_accent,

      // Tree & List Filter Widget (Explorer type-to-filter)
      "listFilterWidget.background": step2,
      "listFilterWidget.outline": CLEAR,
      "listFilterWidget.noMatchesOutline": status.removed,
      "listFilterWidget.shadow": CLEAR,

      "scrollbar.shadow": CLEAR,
      "scrollbarSlider.background": p.scrollbar,
      "scrollbarSlider.hoverBackground": p.scrollbar_hover,
      "scrollbarSlider.activeBackground": p.blue_accent,

      "gitDecoration.addedResourceForeground": status.added_text,
      "gitDecoration.modifiedResourceForeground": p.blue_star,
      "gitDecoration.deletedResourceForeground": status.removed_text,
      "gitDecoration.untrackedResourceForeground": p.teal_blend,
      "gitDecoration.ignoredResourceForeground": p.fg_dim,
      "gitDecoration.conflictingResourceForeground": p.orange_blend,

      "notebook.editorBackground": step4,
      "notebook.cellBorderColor": indentGuide,
      "notebook.focusedCellBorder": p.blue_accent,
      "notebook.cellEditorBackground": step4,
      "notebook.cellStatusBarItemHoverBackground": step2,
    },
    tokenColors: [
      {
        name: "Comments & Docblocks",
        scope: ["comment", "punctuation.definition.comment"],
        settings: {"foreground": p.comment, "fontStyle": "italic"},
      },
      {
        name: "Docstrings",
        scope: ["string.quoted.docstring", "comment.block.documentation"],
        settings: {"foreground": p.docstring, "fontStyle": "italic"},
      },
      {
        name: "Keywords & Storage",
        scope: [
          "keyword",
          "keyword.control",
          "keyword.operator.logical",
          "keyword.operator.wordlike",
          "keyword.operator.new",
          "storage",
          "storage.type",
          "storage.modifier",
        ],
        settings: {"foreground": p.red_star},
      },
      {
        name: "Function Parameters & Decorators",
        scope: [
          "variable.parameter",
          "meta.function.parameters variable",
          "entity.name.variable.parameter",
          "meta.decorator",
          "entity.name.function.decorator",
          "punctuation.definition.decorator",
        ],
        settings: {"foreground": p.orange_blend},
      },
      {
        name: "Classes, Types & Structs",
        scope: [
          "entity.name.type",
          "entity.name.class",
          "entity.other.inherited-class",
          "support.type",
          "support.class",
          "entity.name.namespace",
        ],
        settings: {"foreground": p.yellow_star},
      },
      {
        name: "Strings",
        scope: ["string", "string.quoted", "string.template"],
        settings: {"foreground": p.green_star},
      },
      {
        name: "Operators, Punctuation & Regex",
        scope: [
          "keyword.operator",
          "punctuation.separator",
          "punctuation.terminator",
          "punctuation.accessor",
          "constant.character.escape",
          "punctuation.definition.template-expression",
          "constant.other.placeholder",
          "string.regexp",
        ],
        settings: {"foreground": p.fg_muted},
      },
      {
        name: "Functions & Methods",
        scope: [
          "entity.name.function",
          "support.function",
          "meta.function-call.generic",
          "variable.function",
        ],
        settings: {"foreground": p.blue_star},
      },
      {
        name: "Object Properties & Attributes",
        scope: [
          "variable.other.property",
          "support.variable.property",
          "meta.attribute",
          "entity.other.attribute-name",
        ],
        settings: {"foreground": p.prop_blue},
      },
      {
        name: "Numbers, Constants & Booleans",
        scope: [
          "constant.numeric",
          "constant.language",
          "constant.character",
          "constant.other",
          "variable.other.constant",
        ],
        settings: {"foreground": p.purple_blend},
      },
      {
        name: "Self / This / Language Variables",
        scope: ["variable.language", "variable.language.self", "variable.language.this"],
        settings: {"foreground": p.red_star, "fontStyle": "italic"},
      },
      {
        name: "Variables & Identifiers",
        scope: [
          "variable",
          "variable.other.readwrite",
          "meta.definition.variable",
        ],
        settings: {"foreground": p.fg},
      },
      {
        name: "HTML / JSX / XML Tags",
        scope: ["entity.name.tag", "punctuation.definition.tag"],
        settings: {"foreground": p.red_star},
      },
      {
        name: "JSON / YAML Keys",
        scope: [
          "support.type.property-name.json",
          "entity.name.tag.yaml",
        ],
        settings: {"foreground": p.blue_star},
      },
      {
        name: "Markdown Headings",
        scope: ["markup.heading", "entity.name.section.markdown"],
        settings: {"foreground": p.red_star, "fontStyle": "bold"},
      },
      {
        name: "Markdown Bold",
        scope: ["markup.bold"],
        settings: {"foreground": p.fg, "fontStyle": "bold"},
      },
      {
        name: "Markdown Italic",
        scope: ["markup.italic"],
        settings: {"foreground": p.fg_muted, "fontStyle": "italic"},
      },
      {
        name: "Markdown Inline Code & Raw Blocks",
        scope: ["markup.inline.raw", "markup.fenced_code.block"],
        settings: {"foreground": p.green_star},
      },
      {
        name: "Markdown Links",
        scope: [
          "markup.underline.link",
          "string.other.link",
          "support.class.math",
          "constant.character.math",
        ],
        settings: {"foreground": p.blue_star},
      },
    ],
    semanticTokenColors: {
      function: p.blue_star,
      method: p.blue_star,
      class: p.yellow_star,
      type: p.yellow_star,
      interface: p.yellow_star,
      namespace: p.prop_blue,
      parameter: p.orange_blend,
      "variable.readonly": p.purple_blend,
      property: p.prop_blue,
      keyword: p.red_star,
      number: p.purple_blend,
      string: p.green_star,
      decorator: p.orange_blend,
    },
  };

  if (p.high_contrast) outlineEverything(theme.colors, p);
  Object.assign(theme.colors, overrides);
  return theme;
}

/** Build a theme from any 4 hex colors. */
const themeFromPalette = (name, type, stops) => buildTheme(name, type, rolesFromPalette(stops, type));

module.exports = { buildTheme, themeFromPalette };

if (require.main === module) {
  const items = JSON.parse(require("fs").readFileSync(0, "utf8"));
  process.stdout.write(
    JSON.stringify(
      items.map((item) =>
        item.stops
          ? themeFromPalette(item.label, item.type, item.stops)
          : buildTheme(item.label, item.type, item.palette, item.overrides)
      )
    )
  );
}
