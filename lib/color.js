"use strict";

/** Color math shared by the theme generator, the extension and the tests. No dependencies. */

function hexToRgb(hex) {
  const h = String(hex).replace("#", "").slice(0, 6);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

// Half-to-even, so generated themes stay byte-identical to the original Python generator.
function roundHalfEven(v) {
  const floor = Math.floor(v);
  const diff = v - floor;
  if (diff !== 0.5) return Math.round(v);
  return floor % 2 === 0 ? floor : floor + 1;
}

function rgbToHex([r, g, b], alpha = "") {
  const part = (v) =>
    Math.max(0, Math.min(255, roundHalfEven(v)))
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
  return `#${part(r)}${part(g)}${part(b)}${alpha}`;
}

function lerpHex(c1, c2, t, alpha = "") {
  const a = hexToRgb(c1);
  const b = hexToRgb(c2);
  return rgbToHex(
    a.map((v, i) => v + (b[i] - v) * t),
    alpha
  );
}

/** Sample a multi-stop gradient at position t in [0, 1]. */
function multiStopLerp(stops, t, alpha = "") {
  if (t <= 0) return lerpHex(stops[0], stops[0], 0, alpha);
  if (t >= 1) return lerpHex(stops[stops.length - 1], stops[stops.length - 1], 0, alpha);
  const scaled = t * (stops.length - 1);
  const idx = Math.trunc(scaled);
  return lerpHex(stops[idx], stops[Math.min(idx + 1, stops.length - 1)], scaled - idx, alpha);
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const minContrast = (hex, surfaces) => Math.min(...surfaces.map((s) => contrast(hex, s)));

// ---------------------------------------------------------------------------
// OKLCH: perceptual lightness / chroma / hue, so nudging one never shifts the others.
// ---------------------------------------------------------------------------

const toLinear = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toGamma = (c) => 255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function hexToOklab(hex) {
  const [r, g, b] = hexToRgb(hex).map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function hexToOklch(hex) {
  const [L, a, b] = hexToOklab(hex);
  return [L, Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360];
}

function oklchToLinearRgb(L, C, H) {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** OKLCH to hex, reducing chroma until the color fits in sRGB. */
function oklch(L, C, H) {
  const lightness = Math.max(0, Math.min(1, L));
  let chroma = Math.max(0, C);
  let rgb = oklchToLinearRgb(lightness, chroma, H);
  for (let i = 0; i < 40 && rgb.some((v) => v < -0.0005 || v > 1.0005); i++) {
    chroma *= 0.93;
    rgb = oklchToLinearRgb(lightness, chroma, H);
  }
  return rgbToHex(rgb.map((v) => toGamma(Math.max(0, Math.min(1, v)))));
}

const oklabDistance = (a, b) => {
  const la = hexToOklab(a);
  const lb = hexToOklab(b);
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
};

/**
 * Move a color away from its background, keeping hue, until it reaches `target` contrast against
 * every surface. Colors that already pass are returned untouched.
 */
function ensureContrast(hex, surfaces, target, lighten) {
  if (minContrast(hex, surfaces) >= target) return hex;
  const [L, C, H] = hexToOklch(hex);
  for (let i = 1; i <= 200; i++) {
    const next = oklch(L + (lighten ? 1 : -1) * i * 0.005, C, H);
    if (minContrast(next, surfaces) >= target) return next;
  }
  return lighten ? "#FFFFFF" : "#000000";
}

module.exports = {
  hexToRgb,
  rgbToHex,
  lerpHex,
  multiStopLerp,
  luminance,
  contrast,
  minContrast,
  hexToOklab,
  hexToOklch,
  oklch,
  oklabDistance,
  ensureContrast,
};
