"use strict";

/**
 * Derives a full set of theme color roles from any 4-color palette, for light or dark.
 * Surfaces carry a faint tint of the palette; code colors take their hues from it, spread apart
 * when two of them would look the same. Gray palettes get muted stand-in hues so code stays readable.
 */

const { hexToOklch, oklch, oklabDistance, ensureContrast, multiStopLerp } = require("./color");

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Stand-in hues for palettes with no hue of their own: rose, amber, sage, slate blue
const NEUTRAL_HUES = [12, 75, 155, 250];
// Terminal programs expect red to be red, so ANSI hues are fixed and only their strength varies
const ANSI_HUES = { red: 25, green: 148, yellow: 82, blue: 255, magenta: 330, cyan: 205 };

function ansiRoles(surfaces, light, chroma) {
  const ansi = {};
  for (const [name, hue] of Object.entries(ANSI_HUES)) {
    const tone = (l) => ensureContrast(oklch(l, chroma, hue), surfaces, 4.5, !light);
    ansi[`ansi_${name}`] = tone(light ? 0.49 : 0.74);
    ansi[`ansi_bright_${name}`] = tone(light ? 0.42 : 0.82);
  }
  return ansi;
}

function rolesFromPalette(stops, type) {
  const light = type === "light";
  const lch = stops.map(hexToOklch);
  const avgChroma = lch.reduce((sum, c) => sum + c[1], 0) / 4;
  const strongest = lch.reduce((best, c) => (c[1] > best[1] ? c : best));
  const neutral = strongest[1] < 0.03;
  const baseHue = strongest[2];

  const surfaceL = light ? [0.945, 0.965, 0.982, 0.993] : [0.155, 0.18, 0.205, 0.225];
  const surfaces = lch.map(([, c, h], i) =>
    oklch(surfaceL[i], Math.min(c * (light ? 0.3 : 0.24), light ? 0.034 : 0.028), h)
  );
  const canvas = multiStopLerp(surfaces, 0.85);

  const hues = neutral ? NEUTRAL_HUES : lch.map((c) => c[2]);
  const chromas = lch.map(([, c]) =>
    neutral ? (light ? 0.075 : 0.06) : clamp(c * 0.8, 0.05, light ? 0.14 : 0.125)
  );

  const chosen = [];
  const pick = (stop, lightness, chromaScale = 1, minDistance = 0.06) => {
    const shifts = [0, 18, -18, 34, -34, 52, -52, 75, -75, 100, -100];
    let best = null;
    for (const dL of [0, light ? -0.05 : 0.05, light ? 0.04 : -0.05]) {
      for (const shift of shifts) {
        const color = ensureContrast(
          oklch(lightness + dL, chromas[stop] * chromaScale, hues[stop] + shift),
          [canvas],
          5.5,
          !light
        );
        const distance = Math.min(1, ...chosen.map((c) => oklabDistance(c, color)));
        if (distance >= minDistance) {
          chosen.push(color);
          return color;
        }
        if (!best || distance > best.distance) best = { color, distance };
      }
    }
    chosen.push(best.color);
    return best.color;
  };

  const keyword = pick(0, light ? 0.45 : 0.76);
  const fn = pick(3, light ? 0.43 : 0.82);
  const string = pick(2, light ? 0.45 : 0.79);
  const typeName = pick(1, light ? 0.42 : 0.86);
  const number = pick(0, light ? 0.41 : 0.78, 0.9);
  const param = pick(1, light ? 0.44 : 0.8, 0.7, 0.04);
  const prop = pick(3, light ? 0.4 : 0.87, 0.55, 0.04);

  const fgTone = (l, c) => oklch(l, neutral ? c * 0.3 : c, baseHue);
  const fg = light ? fgTone(0.25, 0.025) : fgTone(0.94, 0.012);
  const accent = ensureContrast(
    neutral ? oklch(light ? 0.45 : 0.72, 0.012, 260) : oklch(light ? 0.53 : 0.68, clamp(strongest[1], 0.08, 0.17), baseHue),
    surfaces,
    3.2,
    !light
  );
  const glow = neutral ? accent : oklch(light ? 0.65 : 0.76, clamp(strongest[1], 0.07, 0.15), baseHue);

  const ansi = ansiRoles(surfaces, light, neutral ? 0.09 : clamp(avgChroma * 1.1, 0.085, 0.15));

  return {
    gradient_stops: surfaces,
    line_num: fgTone(light ? 0.6 : 0.52, 0.03),
    selection: `${accent}${light ? "26" : "3D"}`,
    selection_inactive: `${accent}${light ? "14" : "22"}`,
    selection_highlight: `${glow}${light ? "24" : "28"}`,
    word_highlight: `${accent}${light ? "18" : "22"}`,
    word_highlight_strong: `${accent}${light ? "26" : "30"}`,
    find_match: `${glow}${light ? "48" : "48"}`,
    find_match_highlight: `${accent}${light ? "22" : "2A"}`,
    scrollbar: `${glow}${light ? "38" : "2C"}`,
    scrollbar_hover: `${accent}${light ? "58" : "50"}`,
    fg,
    fg_muted: light ? fgTone(0.45, 0.03) : fgTone(0.77, 0.025),
    fg_dim: light ? fgTone(0.55, 0.03) : fgTone(0.62, 0.028),
    comment: light ? fgTone(0.55, 0.03) : fgTone(0.62, 0.028),
    docstring: light ? oklch(0.47, 0.05, hues[2]) : oklch(0.74, 0.05, hues[2]),
    badge_fg: "#FFFFFF",
    ansi_black: light ? fg : surfaces[0],
    ansi_white: light ? surfaces[0] : fg,
    red_star: keyword,
    orange_blend: param,
    yellow_star: typeName,
    green_star: string,
    teal_blend: ansi.ansi_cyan,
    blue_star: fn,
    blue_accent: accent,
    prop_blue: prop,
    purple_blend: number,
    ...ansi,
  };
}

module.exports = { ansiRoles, rolesFromPalette };
