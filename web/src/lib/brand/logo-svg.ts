// The OpenAgentd logo as SVG markup, built from the outlines in logo-data.ts.
// Source of truth: lthoangg/openagentd web/src/lib/brand/. Used by
// scripts/brand/brand.ts (standalone files) there, and copied as is into
// openagentd.dev (src/lib/, for Logo.astro and the social cards) by its
// `bun run brand`. Keep the only import `./logo-data`: no path aliases.
// Colors and the intro animation live in logo.css (src/styles/ on the site):
// the ink is currentColor and the running line is var(--signal), so the logo
// follows the page's color scheme.
import { LOGO } from './logo-data';

/** The Paper colors, for files that cannot read the page's tokens. */
export const PAPER = {
  light: { bg: '#faf6ec', ink: '#1a1714', signal: '#3b82c2' },
  dark: { bg: '#15110d', ink: '#f5ebd8', signal: '#7cc2f0' },
} as const;

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function label(title?: string) {
  return title ? ` role="img" aria-label="${esc(title)}"` : ' aria-hidden="true" focusable="false"';
}

/** The mark's five lines; the crossbar is Signal Blue. */
const lines = (paths: readonly string[]) =>
  paths.map((d, i) => `<path class="oad-line oad-n${i}${i === LOGO.run ? ' oad-signal' : ''}" d="${d}"/>`).join('');

interface MarkOptions {
  title?: string;
  className?: string;
  /** The drawing for 16 px, on whole pixels. */
  small?: boolean;
}

/** The mark on its 64-unit grid. */
export function markSvg({ title, className = '', small = false }: MarkOptions): string {
  const { grid } = LOGO.mark;
  return `<svg class="${`oad-logo ${className}`.trim()}" viewBox="0 0 ${grid} ${grid}"${label(title)}>${lines(small ? LOGO.mark.small : LOGO.mark.lines)}</svg>`;
}

interface WordmarkOptions {
  /** Accessible name; omit for a decorative copy (aria-hidden). */
  title?: string;
  className?: string;
  /** Play the intro on load, or when scrolled into view (needs in-view.ts). */
  intro?: 'load' | 'view';
  /** Leave a margin around the word (standalone files). */
  pad?: boolean;
}

/** The wordmark: the name with the mark as its A. */
export function wordmarkSvg({ title, className = '', intro, pad = false }: WordmarkOptions): string {
  const [x, y, w, h] = LOGO.viewBox;
  const margin = pad ? 0.12 * LOGO.em : 0;
  const vb = [x - margin, y - margin, w + 2 * margin, h + 2 * margin].map((n) => Math.round(n * 10) / 10).join(' ');
  const letters = (from: number, to?: number) => LOGO.letters.slice(from, to).map((d) => `<path d="${d}"/>`).join('');
  const before = `<g class="oad-before">${letters(0, LOGO.a)}</g>`;
  const after = `<g class="oad-after" transform="translate(${LOGO.shift} 0)">${letters(LOGO.a + 1)}</g>`;
  const play = intro ? ` data-intro="${intro}"${intro === 'view' ? ' data-animate' : ''}` : '';
  return `<svg class="${`oad-logo ${className}`.trim()}" viewBox="${vb}"${play}${label(title)}>${before}${lines(LOGO.wordmarkLines)}${after}</svg>`;
}
