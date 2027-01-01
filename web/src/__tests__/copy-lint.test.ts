/**
 * Wording guard for text people read (DESIGN.md → Touch behaviour follows the input).
 *
 * The same screens run under a mouse and under a finger, so text does not
 * say "click" or "tap" unless it can only be read on one of them. Every
 * such string in the app's source (tests left out, comments ignored) is
 * listed in ``POINTER_VERBS`` with the reason it is right for everyone who
 * sees it; anything else uses a verb that fits both ("open", "choose",
 * "select").
 *
 * The counts are exact, not maxima: fixing a string means deleting its
 * entry, so the list only shrinks. Shortcut glyphs have their own rule in
 * ``design-lint.test.ts`` (``mac-glyph-in-copy``).
 *
 * ``ONE_SPELLING`` holds the words that have a single form everywhere
 * (DESIGN.md, "One name per thing"): a failure starts "Couldn't", the
 * button that tries again is "Retry", what cannot come back "can't be
 * undone", and an unreachable server is "Can't reach".
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { SRC, sourceFiles } from './helpers/source-scan'

/**
 * The source with every comment blanked (line breaks kept). Quoted strings
 * end at the line's end, so an apostrophe in JSX text ("can't") costs at
 * most the rest of its line.
 */
function stripComments(source: string): string {
  let out = ''
  let state: 'code' | 'single' | 'double' | 'template' | 'line' | 'block' = 'code'
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i]
    const next = source[i + 1]
    if (state === 'line') {
      if (char === '\n') { state = 'code'; out += char }
      continue
    }
    if (state === 'block') {
      if (char === '*' && next === '/') { state = 'code'; i += 1 } else if (char === '\n') out += char
      continue
    }
    if (state === 'code') {
      // "http://": a slash pair after a colon is a URL, not a comment.
      if (char === '/' && next === '/' && source[i - 1] !== ':') { state = 'line'; continue }
      if (char === '/' && next === '*') { state = 'block'; i += 1; continue }
      if (char === "'") state = 'single'
      else if (char === '"') state = 'double'
      else if (char === '`') state = 'template'
      out += char
      continue
    }
    out += char
    if (char === '\\' && next !== undefined && next !== '\n') { out += next; i += 1; continue }
    if (state === 'single' && (char === "'" || char === '\n')) state = 'code'
    else if (state === 'double' && (char === '"' || char === '\n')) state = 'code'
    else if (state === 'template' && char === '`') state = 'code'
  }
  return out
}

const QUOTED = /'(?:[^'\n\\]|\\.)*'|"(?:[^"\n\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g
/** A module path is not text: `} from '@/lib/notification-taps'`. */
const MODULE_PATH = /\bfrom\s+['"][^'"\n]+['"]/g
/** Text after a tag or an expression, up to the next one or the line's end (a backtick means a template, already read). */
const JSX_INLINE = /(?<=[>}])[^<>{}\n=;()`]*[A-Za-z][^<>{}\n=;()`]*(?=[<{]|$)/gm
/** A line of prose inside JSX: starts with a capital, carries no code punctuation. */
const JSX_LINE = /^[ \t]*[A-Z][^<>{}\n=;()]*$/gm

/** Every piece of literal text in a source: quoted strings and JSX text. */
function literalText(source: string): string[] {
  const code = stripComments(source).replace(MODULE_PATH, '')
  return [...(code.match(QUOTED) ?? []), ...(code.match(JSX_INLINE) ?? []), ...(code.match(JSX_LINE) ?? [])]
}

const POINTER_VERB = /\b(?:double-|right-)?(?:click|tap)(?:s|ped|ping|ked|king)?\b/i

/** Prose that names a pointer or touch gesture ("Tap to edit", "click Open"). An event name has no space. */
function pointerVerbStrings(source: string): string[] {
  return [...new Set(literalText(source).filter((text) => /\s/.test(text.trim()) && POINTER_VERB.test(text)))]
}

/** Strings that say click or tap, per file, each right for every device that shows it. */
const POINTER_VERBS: Record<string, { count: number; why: string }> = {
  'components/computers/ComputersList.tsx': { count: 1, why: 'the touch branch of the list description; the other branch names the Use button' },
  'components/Sidebar/WorkspaceTree.tsx': { count: 1, why: "the phone Sessions page's first-run hint, which names the floating New session button" },
  'components/Preview/PreviewTabView.tsx': { count: 2, why: 'the commenting line: "Tap" in the phone branch, "Click" in the desktop one' },
  'components/account/InviteCard.tsx': { count: 2, why: 'says what to do on the phone that scans the code' },
  'components/account/AccountSetup.tsx': { count: 1, why: 'a device a phone scanned says what to do on that phone' },
  'components/phone/AccountSection.tsx': { count: 1, why: 'the phone-only Computers screen, about the other phone' },
  'components/phone/AddScannedSheet.tsx': { count: 2, why: 'the phone-only sheet, about the new iPhone or iPad (a computer gets Pick)' },
  'components/settings/pages/settings.desktop.tsx': { count: 1, why: 'the notch setting: macOS desktop only' },
  'components/settings/settings-index.ts': { count: 1, why: 'a search keyword, never shown' },
  'components/WorkspacePanel/DockTabBar.tsx': { count: 1, why: 'a tooltip, which only a pointer shows' },
  'hooks/use-panel-resize.ts': { count: 1, why: 'the resize handle tooltip, which only a pointer shows' },
}

/** The text of a literal without its quotes and outer space. */
function bare(text: string): string {
  return text.trim().replace(/^(['"`])([\s\S]*)\1$/, '$2').trim()
}

/** "X failed" that names a state, not an action that failed: a session's status word, a count of failures. */
const FAILED_STATES = new Set(['Session failed'])

/** Text the app matches in the server's own output (a tool result, a closed question), never shows. */
const SERVER_TEXT = new Set(['Not submitted for review: a scheduled task', 'Scheduled tasks ('])

/** Palette search words: the old name still finds the command, and is never shown. */
const SEARCH_WORDS = new Set(['folder project repo add', 'chat width full wide standard narrow column table'])

/** Wording with one spelling: each rule names what to write instead. */
const ONE_SPELLING: { name: string; use: string; matches: (text: string) => boolean }[] = [
  { name: 'failure-opener', use: `"Couldn't …"`, matches: (text) => /\b(?:Could not|Unable to|Failed to)\b/.test(text) },
  // A title of one word and "failed" ("Save failed", "Undo failed"): say what could not be done.
  { name: 'failure-title', use: `"Couldn't save …" (lib/failure-toast)`, matches: (text) => /^[A-Z][a-z]+ failed\.?$/.test(bare(text)) && !FAILED_STATES.has(bare(text)) },
  { name: 'try-again-button', use: '"Retry"', matches: (text) => bare(text) === 'Try again' },
  { name: 'cannot-be-undone', use: `"This can't be undone."`, matches: (text) => /cannot be undone|\bfor good\b/i.test(text) },
  { name: 'ampersand-send', use: '"Stop and send"', matches: (text) => /Stop (?:&|&amp;) send/.test(text) },
  { name: 'unreachable', use: `"Can't reach {name}"`, matches: (text) => bare(text) === 'Offline' || /Server (?:unreachable|not reachable)/.test(text) },
  // The Stage's words (design/redesign.md): the two modes are Build and
  // Plan, the right-hand region is the canvas, and timed runs are Automations.
  { name: 'canvas-name', use: '"canvas"', matches: (text) => /\bReview panel\b/i.test(text) },
  { name: 'automations-name', use: '"Automations"', matches: (text) => /\bScheduled tasks?\b/i.test(text) && !SERVER_TEXT.has(bare(text)) },
  // A folder the agent works in is a workspace (DESIGN.md glossary), in the
  // sidebar heading, menus, Settings, Usage and every sentence.
  {
    name: 'workspace-name',
    use: '"workspace"',
    matches: (text) => /(?<![.\w])projects?(?![.?\w])/i.test(bare(text)) && (/\s/.test(bare(text)) || /^Projects?$/.test(bare(text))) && !SEARCH_WORDS.has(bare(text)),
  },
  // Three dots after a word are one character, the one menus and buttons use
  // ("Open workspace…"); a marker in tool output (" ... ") is not a word's end.
  { name: 'ellipsis', use: '"…"', matches: (text) => /(?<!\\)[a-z)]\.\.\.(?![./])/.test(bare(text)) },
  // One name per thing (PRODUCT.md): what you have with the agent is
  // a session, and you type in the message box. "Chat" alone names the
  // workspace with no folder.
  { name: 'session-name', use: '"session"', matches: (text) => /\b(?:your chats|this conversation|a (?:fresh )?conversation|the chat|a chat|[Cc]hat width)\b/.test(text) && /\s/.test(bare(text)) && !SEARCH_WORDS.has(bare(text)) },
  { name: 'message-box', use: '"message box"', matches: (text) => /\bchat box\b/i.test(text) },
  { name: 'copy-details', use: '"Copy details"', matches: (text) => /^Copy error(?: details)?$/.test(bare(text)) },
  // A list is searched, never filtered: "Filter models" and "Search models" were one box under two names.
  { name: 'search-box', use: '"Search …"', matches: (text) => /^Filter [a-z$]/.test(bare(text)) },
  { name: 'discard-changes', use: '"Discard changes"', matches: (text) => bare(text) === 'Discard' },
]

function spellingProblems(file: string, source: string): string[] {
  return literalText(source).flatMap((text) =>
    ONE_SPELLING.filter((rule) => rule.matches(text)).map((rule) => `${file}: ${rule.name}, write ${rule.use}\n    ${text.trim()}`),
  )
}

/**
 * Text people read has no em or en dash (DESIGN.md): a sentence takes a colon,
 * a comma or a full stop; a range takes a hyphen; an empty value shows nothing.
 */
const DASH = /[—–]/
/** A JSX text node that is only a dash, such as an empty cell's placeholder. */
const JSX_DASH = /(?<=>)[ \t]*[—–][ \t]*(?=<)/g

function dashStrings(source: string): string[] {
  const code = stripComments(source).replace(MODULE_PATH, '')
  return [...new Set([...literalText(source).filter((text) => DASH.test(text)), ...(code.match(JSX_DASH) ?? [])])]
}

/** Files whose dashed literals no one reads, each with the reason. */
const DASH_EXEMPT: Record<string, string> = {
  'utils/team-results.ts': "a pattern for the team tool's own result text, never shown",
  'utils/file-refs.ts': 'a pattern that reads a line range a model wrote with an en dash',
  'utils/markdown.tsx': 'a regex holding a backtick reads to the scanner as a template that swallows comments',
  'utils/code-highlight.ts': 'a regex holding a backtick reads to the scanner as a template that swallows comments',
}

describe('the scanner', () => {
  it('reads strings and JSX text, not comments or code', () => {
    const source = [
      "// Tap to edit is the phone's wording",
      'const tapped = armed',
      "window.addEventListener('click', handler)",
      'for (const tap of taps) open(tap)',
      "const title = 'Click to expand'",
      '<span>{label} · Tap to edit</span>',
      "import type { NotificationTarget } from '@/lib/notification-taps'",
      '{/* a double-click here',
      '    maximizes the window */}',
      '<p>',
      '  On your phone, tap Scan QR code.',
      '</p>',
      'const hint = `${sorted} · click to filter`',
    ].join('\n')
    expect(pointerVerbStrings(source)).toEqual([
      "'Click to expand'",
      '`${sorted} · click to filter`',
      ' · Tap to edit',
      '  On your phone, tap Scan QR code.',
    ])
  })

  it('keeps a URL whole and ends a string at the end of its line', () => {
    expect(stripComments("const url = 'http://host' // trailing\n<p>can't</p> // gone\nconst a = 1 /* b */ + 2")).toBe(
      "const url = 'http://host' \n<p>can't</p> // gone\nconst a = 1  + 2",
    )
  })

  it('flags each word that has one spelling, and leaves a sentence that merely contains it', () => {
    const source = [
      "const title = 'Could not pin session'",
      "setError('Unable to open workspace')",
      '<Button>Try again</Button>',
      "const body = 'The reset was refused. Try again later.'",
      '<p>This cannot be undone.</p>',
      "const label = 'Stop & send'",
      "return 'Offline'",
      "const hint = 'Works offline too'",
      "push({ tone: 'error', title: 'Save failed' })",
      "draft.error = { title: 'Undo failed', message }",
      "const note = 'Session failed'",
      "<Button aria-label=\"Review panel\" />",
      "const title = 'Scheduled tasks'",
    ].join('\n')
    expect(spellingProblems('x.tsx', source).map((line) => line.split(',')[0])).toEqual([
      'x.tsx: failure-opener',
      'x.tsx: failure-opener',
      'x.tsx: ampersand-send',
      'x.tsx: unreachable',
      'x.tsx: failure-title',
      'x.tsx: failure-title',
      'x.tsx: canvas-name',
      'x.tsx: automations-name',
      'x.tsx: try-again-button',
      'x.tsx: cannot-be-undone',
    ])
  })

  it('holds the sweep words: workspace, one ellipsis, Copy details, Discard changes', () => {
    const source = [
      "const hint = 'Your projects'",
      "const field = 'Filter models'",
      "const heading = 'Projects'",
      "const keywords = 'folder project repo add'",
      "const value = 'project'",
      'const name = `${s.project?.name ?? s.name}`',
      "const label = 'Open workspace...'",
      "const marker = 'head\\n... truncated ...'",
      "const path = '../src'",
      "const label = 'Open workspace…'",
      "const copy = 'Copy error details'",
      "const discard = 'Discard'",
      "const discard2 = 'Discard changes'",
    ].join('\n')
    expect(spellingProblems('x.tsx', source).map((line) => line.split(',')[0].split(': ')[1])).toEqual([
      'workspace-name',
      'search-box',
      'workspace-name',
      'ellipsis',
      'copy-details',
      'discard-changes',
    ])
  })

  it('finds a dash in strings, JSX text and a dash-only cell, not in comments', () => {
    const source = [
      '// a range — in a comment is fine',
      "const hint = 'Hidden — saved'",
      'const lines = `Lines ${a}–${b}`',
      '<p>Standby — used later</p>',
      "<td>{task.next ?? '—'}</td>",
      '<span className="muted">—</span>',
      "const ok = 'Lines 1-4'",
    ].join('\n')
    expect(dashStrings(source)).toEqual([
      "'Hidden — saved'",
      '`Lines ${a}–${b}`',
      "'—'",
      'Standby — used later',
      '—',
    ])
  })
})

/**
 * A middle dot between facts is going: a comma, a space or a line of its own
 * says the same. This is how many literals still hold one. It only falls:
 * take some out and lower it.
 */
const MIDDLE_DOTS_LEFT = 56

describe('wording', () => {
  const files = sourceFiles(SRC).map((path) => ({ file: relative(SRC, path), source: readFileSync(path, 'utf8') }))

  it('says click or tap only where one device reads it', () => {
    const found: Record<string, string[]> = {}
    for (const { file, source } of files) {
      const strings = pointerVerbStrings(source)
      if (strings.length > 0) found[file] = strings
    }
    const problems = [
      ...Object.entries(found)
        .filter(([file, strings]) => strings.length !== (POINTER_VERBS[file]?.count ?? 0))
        .map(([file, strings]) => `${file}: ${strings.length} (listed ${POINTER_VERBS[file]?.count ?? 0})\n    ${strings.join('\n    ')}`),
      ...Object.keys(POINTER_VERBS).filter((file) => !found[file]).map((file) => `${file}: listed but clean, delete its entry`),
    ]
    expect(problems).toEqual([])
  })

  it('spells a failure, a retry, no way back and an unreachable server one way', () => {
    expect(files.flatMap(({ file, source }) => spellingProblems(file, source))).toEqual([])
  })

  it('calls every search box "Search" and nothing more', () => {
    const named = files.flatMap(({ file, source }) =>
      (stripComments(source).match(/placeholder[=:]\s*\{?["'`]Search[^"'`\n]+/g) ?? []).map((text) => `${file}: ${text}`))
    // A ⌘K list has no heading of its own, so its field names it. The model picker keeps its look on purpose.
    expect(named.filter((line) => !/^components\/(?:AgentChatView\/palette\w+\.ts|composer\/RunPicker\.tsx):/.test(line))).toEqual([])
  })

  it('adds no middle dot', () => {
    const left = files.flatMap(({ source }) => literalText(source).filter((text) => text.includes('·')))
    expect(left.length).toBe(MIDDLE_DOTS_LEFT)
  })

  it('has no em or en dash in text people read', () => {
    const problems = files.flatMap(({ file, source }) => (DASH_EXEMPT[file] ? [] : dashStrings(source).map((text) => `${file}: ${text.trim()}`)))
    const clean = Object.keys(DASH_EXEMPT).filter((file) => !dashStrings(files.find((entry) => entry.file === file)?.source ?? '').length)
    expect([...problems, ...clean.map((file) => `${file}: exempt but clean, delete its entry`)]).toEqual([])
  })
})
