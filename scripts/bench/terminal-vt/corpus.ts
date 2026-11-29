/**
 * Deterministic terminal output corpora. Each corpus is split into
 * `prefix` (what the shell printed while nobody was attached) and `suffix`
 * (what it prints after the client comes back). Same seed, same bytes.
 *
 * The TUI and progress suffixes only send partial updates (cursor moves,
 * changed cells), like real programs do, so a client whose state is wrong
 * after reattaching stays wrong.
 */

export const COLS = 120
export const ROWS = 36

export interface Corpus {
  name: string
  description: string
  prefix: Uint8Array
  suffix: Uint8Array
}

const ESC = '\x1b'
const CSI = `${ESC}[`
const enc = new TextEncoder()

function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!,
  }
}
type Rng = ReturnType<typeof rng>

const WORDS = 'error warning note compiling building linking checking resolved fetched module crate package src lib main test index render state buffer socket session terminal cursor screen scroll region frame update'.split(' ')
const PATHS = ['src/lib.rs', 'web/src/App.tsx', 'appv3/crates/terminal/src/lib.rs', 'scripts/bench/run.ts', 'docs/index.md']

function words(r: Rng, n: number): string {
  return Array.from({ length: n }, () => r.pick(WORDS)).join(' ')
}

/** Build a string until it reaches `bytes` UTF-8 bytes. */
function fill(bytes: number, step: () => string): string {
  const parts: string[] = []
  let size = 0
  while (size < bytes) {
    const s = step()
    parts.push(s)
    size += enc.encode(s).length
  }
  return parts.join('')
}

// ── shell log: prompts (OSC 7 / OSC 133 / title), colored build output ──────

function shellStep(r: Rng): () => string {
  let n = 0
  return () => {
    n++
    if (n % 40 === 1) {
      const dir = `/home/dev/project/${r.pick(['web', 'appv3', 'docs', 'scripts'])}`
      return `${ESC}]7;file://host${dir}${ESC}\\${ESC}]2;dev@host: ${dir}\x07${ESC}]133;A\x07`
        + `${CSI}1;32mdev@host${CSI}0m:${CSI}1;34m${dir}${CSI}0m$ ${ESC}]133;B\x07cargo build --release\r\n${ESC}]133;C\x07`
    }
    const kind = r.int(10)
    if (kind === 0) return `${CSI}1;31merror[E0${100 + r.int(800)}]${CSI}0m${CSI}1m: ${words(r, 6)}${CSI}0m\r\n  ${CSI}1;34m-->${CSI}0m ${r.pick(PATHS)}:${r.int(900)}:${r.int(80)}\r\n`
    if (kind === 1) return `${CSI}1;33mwarning${CSI}0m: ${words(r, 8)}\r\n`
    if (kind === 2) return `${CSI}38;5;${r.int(256)}m${words(r, 30)}${CSI}0m\r\n` // wraps past 120 cols
    if (kind === 3) return `${CSI}38;2;${r.int(256)};${r.int(256)};${r.int(256)}m\t${words(r, 4)}\t${r.int(99999)}${CSI}39m\r\n`
    return `   ${CSI}1;32mCompiling${CSI}0m ${r.pick(WORDS)}-${r.pick(WORDS)} v0.${r.int(30)}.${r.int(9)}\r\n`
  }
}

function shellLog(name: string, seed: number, prefixBytes: number, suffixBytes: number): Corpus {
  const r = rng(seed)
  const step = shellStep(r)
  return {
    name,
    description: `colored build log with prompts, OSC 7/133/title, wrapped lines (${(prefixBytes / 1048576).toFixed(2)} MiB detached)`,
    prefix: enc.encode(fill(prefixBytes, step)),
    suffix: enc.encode(fill(suffixBytes, step)),
  }
}

// ── full-screen TUI on the alternate screen ────────────────────────────────

function tui(seed: number): Corpus {
  const r = rng(seed)
  const shell = shellStep(rng(seed + 1))
  // Shell history before the TUI starts, then the TUI's setup sequence.
  const before = fill(256 * 1024, shell)
  const enter = `${CSI}?1049h${CSI}?1h${ESC}=${CSI}?25l${CSI}?1000h${CSI}?1006h${CSI}?2004h${CSI}2J`
  const box = () => {
    // DEC special graphics box around the screen, title bar, status bar.
    let s = `${CSI}H${CSI}7m${' TOP-LIKE '.padEnd(COLS)}${CSI}27m`
    s += `${CSI}2;1H${ESC}(0l${'q'.repeat(COLS - 2)}k${ESC}(B`
    for (let y = 3; y < ROWS - 1; y++) s += `${CSI}${y};1H${ESC}(0x${ESC}(B${CSI}${y};${COLS}H${ESC}(0x${ESC}(B`
    s += `${CSI}${ROWS - 1};1H${ESC}(0m${'q'.repeat(COLS - 2)}j${ESC}(B`
    return s
  }
  // Rows 3..ROWS-2 scroll as a log via DECSTBM; the header and status stay.
  const region = `${CSI}3;${ROWS - 2}r`
  const frame = () => {
    let s = ''
    for (let i = 0; i < 4; i++) {
      s += `${CSI}${ROWS - 2};2H\n${CSI}${ROWS - 2};2H${CSI}38;5;${r.int(256)}m${words(r, 12).slice(0, COLS - 4)}${CSI}0m`
    }
    const cpu = r.int(100)
    s += `${CSI}1;${COLS - 20}H${CSI}7mcpu ${String(cpu).padStart(3)}%${CSI}27m`
    s += `${CSI}${ROWS};1H${CSI}44;97m${` ${words(r, 5)}`.padEnd(COLS).slice(0, COLS)}${CSI}0m`
    return s
  }
  const prefix = before + enter + box() + region + fill(6 * 1024 * 1024, frame)
  const suffix = fill(64 * 1024, frame)
  return { name: 'tui-alt', description: 'full-screen app on the alternate screen: modes, DECSTBM log region, DEC line drawing, partial redraws', prefix: enc.encode(prefix), suffix: enc.encode(suffix) }
}

// ── multi-line progress redraw (cargo/docker style) ─────────────────────────

function progress(seed: number): Corpus {
  const r = rng(seed)
  const bars = 6
  const pct = Array.from({ length: bars }, () => 0)
  let drawn = false
  const step = () => {
    let s = ''
    // Back to the top of the bar block, then (sometimes) a finished line
    // above it, which pushes the block down one row, then the bars again.
    if (drawn) s += `${CSI}${bars}A`
    if (r.int(20) === 0) s += `\r${CSI}2K${CSI}32m✔${CSI}0m done ${words(r, 5)}\r\n`
    for (let i = 0; i < bars; i++) {
      pct[i] = (pct[i]! + r.int(7)) % 101
      const w = Math.floor(pct[i]! * 0.6)
      s += `\r${CSI}2K${CSI}36m[${'█'.repeat(w)}${' '.repeat(60 - w)}]${CSI}0m ${String(pct[i]).padStart(3)}% layer ${i}\n`
    }
    drawn = true
    return s
  }
  return { name: 'progress', description: 'multi-line progress bars redrawn in place with cursor-up / erase-line', prefix: enc.encode(fill(5 * 1024 * 1024, step)), suffix: enc.encode(fill(64 * 1024, step)) }
}

// ── unicode: CJK, emoji (ZWJ, flags, skin tones), combining, RTL ───────────

function unicode(seed: number): Corpus {
  const r = rng(seed)
  const pieces = ['日本語のテキスト', '中文字符测试', '한국어 텍스트', '👍', '👩‍💻', '👨‍👩‍👧‍👦', '🇻🇳', '🇯🇵', '👋🏽', 'é', 'ñ', 'ö̲', 'مرحبا بالعالم', '→', '├──', '│', '✔', '⚠', 'ascii']
  const step = () => {
    const n = 3 + r.int(10)
    return `${CSI}3${r.int(8)}m${Array.from({ length: n }, () => r.pick(pieces)).join(' ')}${CSI}0m\r\n`
  }
  return { name: 'unicode', description: 'CJK, emoji with ZWJ/flags/skin tones, combining marks, RTL text', prefix: enc.encode(fill(4 * 1024 * 1024, step)), suffix: enc.encode(fill(32 * 1024, step)) }
}

/**
 * Move the detach point inside a sequence: PTY reads split anywhere, so the
 * last byte the server saw before the client came back can be mid-escape or
 * mid-character. `ESC` cuts inside the last CSI, `utf8` inside the last
 * 3-byte character.
 */
function splitInside(c: Corpus, kind: 'esc' | 'utf8'): Corpus {
  const p = c.prefix
  let at = -1
  for (let i = p.length - 8; i > 0 && at < 0; i--) {
    if (kind === 'esc' && p[i] === 0x1b && p[i + 1] === 0x5b) at = i + 3
    if (kind === 'utf8' && (p[i]! & 0xf0) === 0xe0) at = i + 1
  }
  const all = new Uint8Array(p.length + c.suffix.length)
  all.set(p)
  all.set(c.suffix, p.length)
  return {
    name: `${c.name}-split-${kind}`,
    description: `${c.name}, detached in the middle of ${kind === 'esc' ? 'an escape sequence' : 'a UTF-8 character'}`,
    prefix: all.slice(0, at),
    suffix: all.slice(at),
  }
}

export function corpora(): Corpus[] {
  const shell = shellLog('shell-log', 1, 6 * 1024 * 1024, 64 * 1024)
  const uni = unicode(5)
  return [
    shell,
    splitInside(shell, 'esc'),
    shellLog('small', 2, 300 * 1024, 32 * 1024),
    tui(3),
    progress(4),
    uni,
    splitInside(uni, 'utf8'),
  ]
}
