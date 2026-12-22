// Build the OpenAgentd logo from the Schibsted Grotesk font and write every
// brand file the app, the platform icons, the README, and openagentd.dev use.
// Run `bun install --cwd scripts/brand && bun scripts/brand/brand.ts` after
// changing the geometry below or web/src/lib/brand/logo.css, then
// `python3 scripts/generate_icons.py --force`. Needs Playwright's Chromium for
// the PNGs, Pillow (python3) for the opaque iOS master, and ffmpeg for the
// intro video (skipped if ffmpeg is missing).
//
// The logo has two forms:
// - The mark: an A built from five level lines, like lines of a transcript. The
//   fourth, the crossbar, is Signal Blue: the line running now. Icons, cards.
// - The wordmark: "OpenAgentd" in Schibsted Grotesk 600 with the mark as its A.
// In the intro the A's lines write in, then the letters on both sides (logo.css).
//
// Writes:
// - web/src/lib/brand/logo-data.ts: the outlines, used by the app's Logo.tsx
//   and (synced) by openagentd.dev.
// - documents/assets/brand/logo/: the mark and wordmark as SVG and PNG (light
//   and dark), the animated intro as SVG, MP4, and GIF.
// - documents/assets/brand/web/: favicon.svg, favicon.png (64),
//   favicon-192.png, apple-touch-icon.png; the app's copies in web/public/.
// - documents/assets/brand/icons/ and openagentd-app-icon.png: the platform
//   icon masters that scripts/generate_icons.py turns into native icons.
// - web/index.html: the boot loader's inline mark, between its markers.
//
// The font is the OFL variable TTF (fonts/, with its license): fontkit cannot
// apply variations to WOFF2 files.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as fontkit from 'fontkit';
import { chromium } from 'playwright';

const root = join(import.meta.dir, '../..');
const WORD = 'OpenAgentd';
const A_INDEX = 4;
const WEIGHT = 600;
const TRACKING = -0.02; // em
const EM = 1000; // the wordmark's units per em

// The mark on its 64-unit grid: each line's bars as [x, width].
type Bars = [number, number][];
interface Drawing {
  top: number;
  pitch: number;
  height: number;
  lines: Bars[];
}
const GRID = 64;
const RADIUS = 1.5;
const MARK: Drawing = {
  top: 8,
  pitch: 10.25,
  height: 7,
  lines: [[[25.5, 13]], [[20.5, 23]], [[15.5, 13], [35.5, 13]], [[11, 42]], [[6, 14], [44, 14]]],
};
// The same drawing for 16 px, where 4 units are a pixel: every line is 2
// pixels and every gap 1, so none of them blurs.
const SMALL: Drawing = {
  top: 4,
  pitch: 12,
  height: 8,
  lines: [[[24, 16]], [[20, 24]], [[16, 12], [36, 12]], [[12, 40]], [[4, 16], [44, 16]]],
};
/** The crossbar: the line running now. */
const RUN = 3;

const r1 = (n: number) => Math.round(n * 10) / 10;
const pt = (x: number, y: number) => `${r1(x)} ${r1(y)}`;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** One path per line, scaled and moved into place. */
const drawLines = ({ top, pitch, height, lines }: Drawing, scale = 1, dx = 0, dy = 0): string[] =>
  lines.map((bars, line) =>
    bars
      .map(([x, width]) => {
        const r = r2(RADIUS * scale);
        const [w, h] = [r2((width - 2 * RADIUS) * scale), r2((height - 2 * RADIUS) * scale)];
        const corner = (cx: number, cy: number) => `a${r} ${r} 0 0 1 ${cx * r} ${cy * r}`;
        return (
          `M${r2(dx + (x + RADIUS) * scale)} ${r2(dy + (top + line * pitch) * scale)}` +
          `h${w}${corner(1, 1)}v${h}${corner(-1, 1)}h${-w}${corner(-1, -1)}v${-h}${corner(1, -1)}z`
        );
      })
      .join(''),
  );

// --- The font ---------------------------------------------------------------

const font = fontkit.openSync(join(root, 'scripts/brand/fonts/SchibstedGrotesk-wght.ttf')) as fontkit.Font & {
  variationCoords: number[];
  unitsPerEm: number;
  capHeight: number;
};
font.variationCoords = [WEIGHT];
const S = EM / font.unitsPerEm;

type Cmd = { command: string; args: number[] };
function glyphPath(glyph: fontkit.Glyph, x: number): string {
  return (glyph.path.commands as Cmd[])
    .map(({ command, args }) => {
      const p = [];
      for (let i = 0; i < args.length; i += 2) p.push(pt(x + args[i]! * S, -args[i + 1]! * S));
      switch (command) {
        case 'moveTo': return `M${p[0]}`;
        case 'lineTo': return `L${p[0]}`;
        case 'quadraticCurveTo': return `Q${p.join(' ')}`;
        case 'bezierCurveTo': return `C${p.join(' ')}`;
        default: return 'Z';
      }
    })
    .join('');
}

const run = font.layout(WORD);
let pen = 0;
let minY = 0;
let maxY = 0;
let minX = Infinity;
let maxX = -Infinity;
const placed = run.glyphs.map((glyph, i) => {
  const x = pen;
  pen += run.positions[i]!.xAdvance * S + TRACKING * EM;
  const box = glyph.path.bbox;
  minX = Math.min(minX, x + box.minX * S);
  maxX = Math.max(maxX, x + box.maxX * S);
  minY = Math.min(minY, -box.maxY * S);
  maxY = Math.max(maxY, -box.minY * S);
  return { glyph, x, box };
});

// --- The wordmark's A: the mark, from the baseline to the capitals' height ----

const markTop = MARK.top;
const markHeight = (MARK.lines.length - 1) * MARK.pitch + MARK.height;
const markLeft = MARK.lines.at(-1)![0]![0];
const markWidth = GRID - 2 * markLeft;
const scale = (font.capHeight * S) / markHeight;
/** From the "n" to the mark, and from the mark to the "g", whose round side sits closer. */
const BEFORE = 0.072 * EM;
const AFTER = 0.059 * EM;
const n = placed[A_INDEX - 1]!;
const g = placed[A_INDEX + 1]!;
const left = n.x + n.box.maxX * S + BEFORE;
/** How far the letters after the A move to make room for the mark. */
const shift = r1(left + markWidth * scale + AFTER - (g.x + g.box.minX * S));

const box = (right: number) => [minX, minY, right - minX, maxY - minY].map(r1);
const data = {
  em: EM,
  // Ink boxes as [x, y, width, height], baseline at y = 0: the wordmark's, and
  // the name's alone.
  viewBox: box(maxX + shift),
  nameBox: box(maxX),
  letters: placed.map(({ glyph, x }) => glyphPath(glyph, x)),
  wordmarkLines: drawLines(MARK, scale, left - markLeft * scale, -(markTop + markHeight) * scale),
  // The wordmark leaves out the font's A and moves the letters after it.
  a: A_INDEX,
  shift,
  // Which line is Signal Blue, here and in the mark.
  run: RUN,
  // `small` is the mark at 16 px.
  mark: { grid: GRID, lines: drawLines(MARK), small: drawLines(SMALL) },
};

writeFileSync(
  join(root, 'web/src/lib/brand/logo-data.ts'),
  `// Generated by scripts/brand/brand.ts; do not edit by hand.\n` +
    `// Schibsted Grotesk ${WEIGHT}, ${TRACKING}em tracking, ${EM} units per em.\n` +
    `export const LOGO = ${JSON.stringify(data, null, 2)} as const;\n`,
);
console.log('wrote web/src/lib/brand/logo-data.ts');

// --- Files ------------------------------------------------------------------

const { markSvg, wordmarkSvg, PAPER } = await import('../../web/src/lib/brand/logo-svg');
const css = readFileSync(join(root, 'web/src/lib/brand/logo.css'), 'utf8');
const assetsDir = join(root, 'documents/assets/brand');
const brandDir = join(assetsDir, 'logo');
const webDir = join(assetsDir, 'web');
const iconsDir = join(assetsDir, 'icons');
const appPublic = join(root, 'web/public');
rmSync(brandDir, { recursive: true, force: true });
mkdirSync(brandDir, { recursive: true });
mkdirSync(webDir, { recursive: true });
mkdirSync(iconsDir, { recursive: true });

// Standalone SVGs carry their own colors (and, for the intro, the animation),
// so they work as images anywhere: a README, slides, the app.
const standalone = (svg: string, mode: 'light' | 'dark' | 'auto', withCss = false) => {
  const pal = PAPER[mode === 'auto' ? 'light' : mode];
  const colors =
    `svg{color:${pal.ink};--signal:${pal.signal}}.oad-logo{fill:currentColor}.oad-signal{fill:var(--signal)}` +
    (mode === 'auto'
      ? `@media (prefers-color-scheme:dark){svg{color:${PAPER.dark.ink};--signal:${PAPER.dark.signal}}}`
      : '');
  const style = `<style>${colors}${withCss ? css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ') : ''}</style>`;
  return svg.replace(/^<svg([^>]*)>/, `<svg xmlns="http://www.w3.org/2000/svg"$1>${style}`);
};

const files: Record<string, string> = {};
for (const mode of ['light', 'dark'] as const) {
  files[`openagentd-mark-${mode}.svg`] = standalone(markSvg({ title: 'OpenAgentd' }), mode);
  files[`openagentd-wordmark-${mode}.svg`] = standalone(wordmarkSvg({ title: 'OpenAgentd' }), mode, true);
  files[`openagentd-intro-${mode}.svg`] = standalone(
    wordmarkSvg({ title: 'OpenAgentd', intro: 'load', pad: true }),
    mode,
    true,
  );
}
for (const [name, svg] of Object.entries(files)) writeFileSync(join(brandDir, name), `${svg}\n`);
// The tab icon follows the browser's color scheme.
writeFileSync(join(webDir, 'favicon.svg'), `${standalone(markSvg({ small: true }), 'auto')}\n`);
console.log(`wrote documents/assets/brand/logo/ (${Object.keys(files).length} SVGs) and web/favicon.svg`);

// The app's boot loader shows the mark before React or any stylesheet loads,
// so web/index.html carries it inline (colored by its own <style>).
const indexHtml = join(root, 'web/index.html');
const START = '<!-- brand:mark:start -->';
const END = '<!-- brand:mark:end -->';
const html = readFileSync(indexHtml, 'utf8');
const from = html.indexOf(START);
const to = html.indexOf(END);
if (from < 0 || to < from) throw new Error(`web/index.html is missing the ${START} … ${END} markers`);
const bootMark =
  `<svg class="app-boot-loader__logo" viewBox="0 0 ${GRID} ${GRID}" width="88" height="88" aria-hidden="true" focusable="false">` +
  data.mark.lines.map((d, i) => `<path class="app-boot-loader__${i === RUN ? 'run' : 'line'}" d="${d}"/>`).join('') +
  `</svg>`;
writeFileSync(indexHtml, html.slice(0, from + START.length) + bootMark + html.slice(to));
console.log('wrote the boot loader mark in web/index.html');

// --- PNGs and video ---------------------------------------------------------

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function png(file: string, size: [number, number], svg: string, bg: string) {
  await page.setViewportSize({ width: size[0], height: size[1] });
  await page.setContent(
    `<!doctype html><style>*{margin:0}html,body{width:100%;height:100%;background:${bg}}` +
      `body{display:grid;place-items:center}body>svg{width:${size[0]}px;height:${size[1]}px}</style>${svg}`,
  );
  await page.screenshot({ path: file, omitBackground: bg === 'transparent' });
}

for (const mode of ['light', 'dark'] as const) {
  const mark = files[`openagentd-mark-${mode}.svg`]!;
  for (const px of [512, 1024]) await png(join(brandDir, `openagentd-mark-${mode}-${px}.png`), [px, px], mark, 'transparent');
}
// Tab icons: the light mark on a transparent ground (Safari and older
// browsers; the others use favicon.svg).
const light = files['openagentd-mark-light.svg']!;
await png(join(webDir, 'favicon.png'), [64, 64], light, 'transparent');
await png(join(webDir, 'favicon-192.png'), [192, 192], light, 'transparent');

// --- Platform icon masters ----------------------------------------------------
// 1024 px PNGs that scripts/generate_icons.py hands to `cargo tauri icon`.
// All use the dark Paper colors: the cream and blue mark on an Ink tile.

const TILE = '#1c1712';
const HAIRLINE = '#3a2f23';
const markAt = (size: number, ink: string, signal: string, canvas = 1024) =>
  `<svg x="${(canvas - size) / 2}" y="${(canvas - size) / 2}" width="${size}" height="${size}" viewBox="0 0 ${GRID} ${GRID}">` +
  data.mark.lines.map((d, i) => `<path fill="${i === RUN ? signal : ink}" d="${d}"/>`).join('') +
  `</svg>`;
const onTile = (size: number) => markAt(size, PAPER.dark.ink, PAPER.dark.signal);
const tile = (inset: number, rx: number) =>
  `<rect x="${inset + 2}" y="${inset + 2}" width="${1024 - 2 * inset - 4}" height="${1024 - 2 * inset - 4}" rx="${rx}" ` +
  `fill="${TILE}" stroke="${HAIRLINE}" stroke-width="4"/>`;
const svg1024 = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">${body}</svg>`;
const fullBleed = (size: number) => svg1024(`<rect width="1024" height="1024" fill="${TILE}"/>${onTile(size)}`);

// The home-screen icon needs an opaque square; iOS rounds it.
await png(join(webDir, 'apple-touch-icon.png'), [180, 180], fullBleed(655), TILE);
for (const name of ['favicon.svg', 'favicon.png', 'apple-touch-icon.png']) copyFileSync(join(webDir, name), join(appPublic, name));
console.log('wrote the mark PNGs and the favicons (documents/assets/brand/web/, copies in web/public/)');

// macOS (and Linux): Apple's grid, an 824 px tile at a 100 px inset.
await png(join(iconsDir, 'openagentd-icon-macos.png'), [1024, 1024], svg1024(tile(100, 185) + onTile(528)), 'transparent');
// Windows: a full-bleed tile, so the 16-32 px taskbar sizes stay legible.
await png(join(iconsDir, 'openagentd-icon-windows.png'), [1024, 1024], svg1024(tile(16, 180) + onTile(768)), 'transparent');
// Android adaptive foreground: 1024 px = 108 dp, and the A's feet, its
// farthest points, stay inside the 66 dp safe circle. The background is the
// tile color (mobile-icons.json).
await png(join(iconsDir, 'openagentd-icon-android-foreground.png'), [1024, 1024], svg1024(onTile(540)), 'transparent');
// macOS menu bar template: only alpha counts, so all five lines are one color.
await png(
  join(iconsDir, 'openagentd-tray-template.png'),
  [64, 64],
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${markAt(62, '#000', '#000', 64)}</svg>`,
  'transparent',
);
// iOS (and Android legacy icons): opaque, full-bleed Ink; the
// system applies the mask. The App Store rejects an alpha channel, so drop it.
const iosMaster = join(assetsDir, 'openagentd-app-icon.png');
await png(iosMaster, [1024, 1024], fullBleed(655), TILE);
execFileSync('python3', ['-c', 'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("RGB").save(sys.argv[1])', iosMaster]);
writeFileSync(
  join(iconsDir, 'mobile-icons.json'),
  `${JSON.stringify({ default: '../openagentd-app-icon.png', bg_color: TILE.toUpperCase(), android_fg: 'openagentd-icon-android-foreground.png' }, null, 2)}\n`,
);
console.log('wrote the platform icon masters (documents/assets/brand/icons/, openagentd-app-icon.png)');

// The intro, frame by frame: CSS animations are paused and stepped with the
// Web Animations API, so the video matches the SVG exactly.
let ffmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  ffmpeg = false;
  console.warn('ffmpeg not found: skipped the intro video');
}
if (ffmpeg) {
  const W = 1280;
  const H = 720;
  const FPS = 30;
  const PLAY = 2.4;
  const HOLD = 1.5;
  for (const mode of ['light', 'dark'] as const) {
    const frames = join(tmpdir(), `oad-intro-${mode}`);
    rmSync(frames, { recursive: true, force: true });
    mkdirSync(frames, { recursive: true });
    await page.setViewportSize({ width: W, height: H });
    await page.setContent(
      `<!doctype html><style>*{margin:0}body{width:${W}px;height:${H}px;display:grid;place-items:center;background:${PAPER[mode].bg}}` +
        `svg{width:${Math.round(W * 0.56)}px;height:auto}</style>${files[`openagentd-intro-${mode}.svg`]}`,
    );
    const total = Math.round((PLAY + HOLD) * FPS);
    for (let f = 0; f < total; f++) {
      await page.evaluate((ms) => {
        for (const a of document.getAnimations()) {
          a.pause();
          a.currentTime = ms;
        }
      }, Math.min(f / FPS, PLAY) * 1000);
      await page.screenshot({ path: join(frames, `${String(f).padStart(4, '0')}.png`) });
    }
    const input = ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(frames, '%04d.png')];
    execFileSync('ffmpeg', [
      ...input,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart',
      join(brandDir, `openagentd-intro-${mode}.mp4`),
    ]);
    execFileSync('ffmpeg', [
      ...input,
      '-vf', 'fps=25,scale=640:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=32[p];[b][p]paletteuse=dither=none',
      join(brandDir, `openagentd-intro-${mode}.gif`),
    ]);
    rmSync(frames, { recursive: true, force: true });
  }
  console.log('wrote the intro as MP4 and GIF (light and dark)');
}

await browser.close();
