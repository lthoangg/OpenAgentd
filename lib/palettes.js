"use strict";

/** Palette lookup and share codes, for commands that work without the overlay running. */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

/** The curated palettes live in the Studio script; read them from there so there is one list. */
function loadCuratedPalettes(extensionPath) {
  const js = fs.readFileSync(path.join(extensionPath, "js", "gradient-randomizer.js"), "utf8");
  const start = js.indexOf("const CURATED_PALETTES = [");
  const end = js.indexOf("\n  ];", start);
  const name = /const DEFAULT_PALETTE_NAME = ("[^"]+");/.exec(js);
  if (start < 0 || end < 0 || !name) throw new Error("CURATED_PALETTES not found");
  const list = js.slice(js.indexOf("[", start), end + 4);
  return vm
    .runInNewContext(`const DEFAULT_PALETTE_NAME = ${name[1]}; (${list})`)
    .map((p) => ({ name: p.name, stops: Array.from(p.stops, toHex) }));
}

const toHex = (rgb) =>
  `#${Array.from(rgb, (v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;

/** `gradient:Name:9C4A2F-C97B5A-E0B08A-6F7F6A` */
function encodeShareCode({ name, stops }) {
  const safe = encodeURIComponent(name).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return `gradient:${safe}:${stops.map((s) => s.replace("#", "")).join("-")}`;
}

/** Accepts a share code, a Coolors link, or any text containing 4 hex colors. */
function parsePalette(text) {
  const input = String(text || "").trim();
  const code = /gradient:([^:\s]*):([0-9a-f]{6}(?:-[0-9a-f]{6}){3})(?![0-9a-f-])/i.exec(input);
  if (code) {
    let name = "";
    try {
      name = decodeURIComponent(code[1]).trim().slice(0, 60);
    } catch (_) {
      // A damaged name is not a reason to refuse the colors
    }
    return { name: name || "Shared Palette", stops: code[2].split("-").map((h) => `#${h.toUpperCase()}`) };
  }
  const hexes = input.match(/(?:#|\b)[0-9a-f]{6}\b/gi);
  if (!hexes || hexes.length < 4) return null;
  return {
    name: "Custom",
    stops: hexes.slice(0, 4).map((h) => `#${h.replace("#", "").toUpperCase()}`),
  };
}

module.exports = { loadCuratedPalettes, encodeShareCode, parsePalette };
