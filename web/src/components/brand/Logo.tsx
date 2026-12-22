/**
 * The OpenAgentd logo, drawn inline from the generated outlines
 * (`lib/brand/logo-data.ts`, built by `scripts/brand/brand.ts`). Never redraw
 * it by hand.
 *
 * - `Mark`: an A built from five lines of a transcript. The crossbar is Signal
 *   Blue: the line running now. `pulse` slowly pulses it; loaders only.
 * - `Name`: "OpenAgentd" in letters, for beside the mark. The wordmark with the
 *   mark as its A blurs below 20 px, so only the website and media draw it
 *   (`wordmarkSvg` in `lib/brand/logo-svg.ts`).
 *
 * The ink is `currentColor` (callers set it, usually `--color-text`) and the
 * running line is `--logo-signal` (Signal Blue in `index.css` and `tray.css`). No
 * Tailwind classes inside, so the tray popup can use it too. Without `title`
 * the logo is decorative.
 */
import { LOGO } from '@/lib/brand/logo-data'

function a11y(title?: string) {
  return title
    ? ({ role: 'img', 'aria-label': title } as const)
    : ({ 'aria-hidden': true, focusable: false } as const)
}

function Lines({ paths, pulse = false }: { paths: readonly string[]; pulse?: boolean }) {
  return paths.map((d, i) => (
    <path
      key={d}
      d={d}
      fill={i === LOGO.run ? 'var(--logo-signal)' : 'currentColor'}
      className={pulse && i === LOGO.run ? 'oa-mark-pulse' : undefined}
    />
  ))
}

export function Mark({
  size = 88,
  title,
  pulse = false,
  className,
}: {
  size?: number
  title?: string
  pulse?: boolean
  className?: string
}) {
  const { grid, lines, small } = LOGO.mark
  return (
    <svg
      viewBox={`0 0 ${grid} ${grid}`}
      width={size}
      height={size}
      className={className}
      data-logo="mark"
      {...a11y(title)}
    >
      <Lines paths={size <= 16 ? small : lines} pulse={pulse} />
    </svg>
  )
}

export function Name({ height = 20, title, className }: { height?: number; title?: string; className?: string }) {
  const [x, y, w, h] = LOGO.nameBox
  return (
    <svg
      viewBox={`${x} ${y} ${w} ${h}`}
      height={height}
      width={Math.round((height * w) / h * 10) / 10}
      className={className}
      data-logo="name"
      {...a11y(title)}
    >
      {LOGO.letters.map((d) => (
        <path key={d} d={d} fill="currentColor" />
      ))}
    </svg>
  )
}
