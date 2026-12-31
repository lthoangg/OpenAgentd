"use strict";

/**
 * The editor settings the overlay needs, and how to hand them back.
 *
 * `previous` maps each setting to `{ value }`, or `{}` when the user had not set it. It is recorded
 * once, the first time the overlay is enabled, and used again on disable and on uninstall.
 */

const OVERLAY_SETTINGS = {
  "terminal.integrated.gpuAcceleration": "off",
  "terminal.integrated.enableImages": true,
  "editor.guides.bracketPairs": false,
  "editor.bracketPairColorization.enabled": false,
};

/**
 * Decide what to write when enabling. A setting the user changed after we set it is left alone.
 * `ours` means an older version already forced these settings without recording what was there.
 */
function planEnable(current, previous, ours) {
  const nextPrevious = { ...previous };
  const writes = {};
  for (const [key, wanted] of Object.entries(OVERLAY_SETTINGS)) {
    if (nextPrevious[key]) continue;
    const value = current[key];
    nextPrevious[key] = value === undefined || (ours && value === wanted) ? {} : { value };
    if (value !== wanted) writes[key] = wanted;
  }
  return { writes, previous: nextPrevious };
}

/** Values to put back on disable; `undefined` clears the setting. Later user changes are kept. */
function planRestore(current, previous) {
  const writes = {};
  for (const [key, entry] of Object.entries(previous || {})) {
    if (key in OVERLAY_SETTINGS && current[key] === OVERLAY_SETTINGS[key]) writes[key] = entry.value;
  }
  return writes;
}

// ---------------------------------------------------------------------------
// settings.json editing for uninstall, where the VS Code API is not available
// ---------------------------------------------------------------------------

/** Locate top-level properties in a JSON-with-comments document. Returns null if it is malformed. */
function scanTopLevel(text) {
  const props = [];
  let depth = 0;
  let prop = null;
  let closed = false;
  const finish = (end) => {
    if (prop && prop.valueStart !== undefined) {
      prop.valueEnd = prop.lastToken;
      prop.comma = text[end] === "," ? end : -1;
      props.push(prop);
    }
    prop = null;
  };
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) continue;
    if (ch === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return null;
      i = end + 1;
      continue;
    }
    if (closed) return null;
    const start = i;
    if (ch === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      if (i >= text.length) return null;
      if (depth === 1 && !prop) {
        prop = { key: JSON.parse(text.slice(start, i + 1)), start };
        continue;
      }
    } else if (ch === "{" || ch === "[") {
      depth++;
      if (depth === 1) {
        if (ch !== "{") return null;
        continue;
      }
    } else if (ch === "}" || ch === "]") {
      depth--;
      if (depth < 0) return null;
      if (depth === 0) {
        finish(i);
        closed = true;
        continue;
      }
    } else if (depth === 1 && ch === ",") {
      finish(i);
      continue;
    } else if (depth === 1 && ch === ":" && prop && prop.valueStart === undefined) {
      prop.valueStart = -1;
      continue;
    }
    if (depth === 0) return null;
    if (prop) {
      if (prop.valueStart === undefined) return null;
      if (prop.valueStart === -1) prop.valueStart = start;
      prop.lastToken = i + 1;
    }
  }
  return closed ? props : null;
}

function readTopLevel(text) {
  const props = scanTopLevel(text);
  if (!props) return null;
  const out = {};
  for (const p of props) {
    try {
      out[p.key] = JSON.parse(text.slice(p.valueStart, p.valueEnd));
    } catch (_) {
      // Values that contain comments are not ones we manage
    }
  }
  return out;
}

/** Set or (with `undefined`) remove one top-level setting, leaving everything else untouched. */
function editTopLevel(text, key, value) {
  const props = scanTopLevel(text);
  if (!props) return null;
  const index = props.findIndex((p) => p.key === key);
  if (index < 0) return text;
  const p = props[index];
  if (value !== undefined) {
    return text.slice(0, p.valueStart) + JSON.stringify(value) + text.slice(p.valueEnd);
  }
  let from = p.start;
  let to = p.comma >= 0 ? p.comma + 1 : p.valueEnd;
  // Take the whole line when nothing else is on it
  const lineStart = text.lastIndexOf("\n", from - 1) + 1;
  const newline = text.indexOf("\n", to);
  const lineEnd = newline < 0 ? text.length : newline + 1;
  if (!text.slice(lineStart, from).trim() && !text.slice(to, lineEnd).trim()) {
    from = lineStart;
    to = lineEnd;
  }
  let head = text.slice(0, from);
  if (p.comma < 0 && index > 0) {
    // It was the last property, so the one before it no longer needs its comma
    const before = props[index - 1].comma;
    head = head.slice(0, before) + head.slice(before + 1);
  }
  return head + text.slice(to);
}

/** Restore settings in the text of a settings.json. Returns null when it can't be done safely. */
function restoreSettingsText(text, previous) {
  const current = readTopLevel(text);
  if (!current) return null;
  let out = text;
  for (const [key, value] of Object.entries(planRestore(current, previous))) {
    out = editTopLevel(out, key, value);
    if (out === null) return null;
  }
  return readTopLevel(out) ? out : null;
}

module.exports = { OVERLAY_SETTINGS, planEnable, planRestore, readTopLevel, restoreSettingsText };
