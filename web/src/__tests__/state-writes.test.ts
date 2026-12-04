/**
 * State machines guard (``web/src/AGENTS.md`` → State machines). A
 * lifecycle lives in one state field and changes only through its machine's
 * ``transition`` (``lib/machine.ts``); flags such as "working" or "connected"
 * are derived from it with a selector, never stored beside it.
 *
 * ``MACHINES`` lists every machine: the file that defines it and the store
 * fields that hold its state. A ``defineMachine(`` in a file not listed here
 * fails, so a new machine is registered here first. A write to a listed
 * field that is not ``<machine>.transition(…)`` fails too. The first value
 * is set either by a whole file (``initial``) or, tighter, by naming the
 * constant or constructor the machine module exports (``initialValues``:
 * ``liveAnswer: NO_ANSWER`` passes, ``liveAnswer: null`` does not).
 *
 * ``SINGLE_WRITER`` names data a machine reads that has one writer (an
 * agent's status, set only by ``setAgentStatus``).
 */
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../', import.meta.url))

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

const FILES = sourceFiles(SRC).map((path) => ({ rel: relative(SRC, path), text: readFileSync(path, 'utf8') }))

interface MachineEntry {
  /** The file whose ``defineMachine`` call makes it. */
  file: string
  /** Store fields (or a hook's ref, ``name.current``) that hold its state. */
  fields: string[]
  /** Files that may write a field's first value (defaults, a reset). */
  initial: string[]
  /**
   * Constants or constructors, exported by the machine module, that a write
   * may assign as the first value (``liveAnswer: NO_ANSWER``). Narrower than
   * ``initial``: only that expression is allowed, in any file.
   */
  initialValues?: string[]
}

export const MACHINES: Record<string, MachineEntry> = {
  'session run': {
    file: 'stores/useAgentStore/run-state.ts',
    fields: ['sessionRun'],
    initial: ['stores/useAgentStore/stream-slice.ts'],
  },
  'question card': {
    file: 'stores/useAgentStore/question-state.ts',
    fields: ['questionCard'],
    initial: ['stores/useAgentStore/stream-slice.ts'],
  },
  'session link': {
    file: 'stores/useAgentStore/link-state.ts',
    fields: ['streamLink'],
    initial: ['stores/useAgentStore/stream-slice.ts'],
  },
  'transcript follow': {
    file: 'hooks/follow-state.ts',
    fields: ['followMode.current'],
    initial: [],
  },
  'cloud pairing ui': {
    file: 'components/settings/pages/pairing-ui-state.ts',
    // Held by ``useReducer(pairingStep)``, so it has no write to look for.
    fields: ['pairingUi'],
    initial: [],
  },
  'server form': {
    file: 'components/server-form-state.ts',
    // Held by ``useReducer(serverFormStep)``.
    fields: ['formState'],
    initial: [],
  },
  'terminal shell': {
    file: 'stores/terminal-state.ts',
    fields: ['shellState'],
    // The store sets a new tab's first value; the tab bar draws a
    // placeholder for a tab whose session is not in the store yet.
    initial: ['stores/useTerminalStore.ts', 'components/WorkspacePanel/DockTabBar.tsx'],
  },
  'draft handoff': {
    file: 'components/AgentChatView/handoff-state.ts',
    // Held by ``useReducer(handoffStep)``.
    fields: ['handoffState'],
    initial: [],
  },
  'btw answer': {
    file: 'stores/btw-state.ts',
    fields: ['liveAnswer'],
    initial: [],
    // A session starts with no answer; every other write is a transition.
    initialValues: ['NO_ANSWER'],
  },
  'outgoing message': {
    file: 'stores/useAgentStore/outgoing-state.ts',
    // A local of ``sendMessage``, not a store field; it starts from ``beginSend``.
    fields: ['outbound'],
    initial: [],
    initialValues: ['beginSend'],
  },
  'server update': {
    file: 'stores/server-update-state.ts',
    fields: ['updatePhase'],
    initial: ['stores/useServerUpdateStore.ts'],
  },
  'lsp install prompt': {
    file: 'stores/lsp-prompt-state.ts',
    fields: ['lspPrompt'],
    initial: ['stores/useLspInstallStore.ts'],
  },
  'join approval': {
    file: 'hooks/approval-tap-state.ts',
    // Held by ``useReducer(approvalTapStep)``.
    fields: ['approvalTap'],
    initial: [],
  },
  'terminal touch': {
    file: 'components/Terminal/terminal-touch-state.ts',
    fields: ['touchGesture.current'],
    initial: [],
  },
}

/**
 * Fields with one writer: data a machine reads, set only through the named
 * function in the named file. An agent's status mirrors the backend's member
 * state, so any status may follow any other, but it is still written in one
 * place, beside the session run it feeds.
 */
const SINGLE_WRITER: Record<string, { pattern: RegExp; under: string; file: string }> = {
  'agent status (setAgentStatus)': {
    pattern: /\.status\s*=(?![=>])/g,
    under: 'stores/useAgentStore/',
    file: 'stores/useAgentStore/run-state.ts',
  },
}

function count(pattern: RegExp, under: string): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const { rel, text } of FILES) {
    if (!rel.startsWith(under)) continue
    const n = text.match(pattern)?.length ?? 0
    if (n) counts[rel] = n
  }
  return counts
}

describe('state machines', () => {
  it('every defineMachine is registered in MACHINES', () => {
    const defining = FILES.filter(({ rel, text }) => rel !== 'lib/machine.ts' && /\bdefineMachine\s*[<(]/.test(text)).map(({ rel }) => rel)
    expect(defining.sort()).toEqual(Object.values(MACHINES).map((m) => m.file).sort())
  })

  for (const [name, machine] of Object.entries(MACHINES)) {
    it(`${name}: its state changes only through transition`, () => {
      const offenders: string[] = []
      for (const field of machine.fields) {
        const name = field.replace(/\./g, '\\.')
        const first = (machine.initialValues ?? []).map((v) => `${v}\\b`).join('|')
        const firstValue = first ? `(?!\\s*(?:${first}))` : ''
        // ``field = x`` or ``field: x`` (in a set/patch object), unless x is a transition.
        const write = new RegExp(`(?<![\\w.])(?:\\w+\\.)?${name}\\s*(?:=(?![=>])|:(?!:))(?!\\s*[\\w.]*\\.transition\\()${firstValue}`, 'g')
        for (const { rel, text } of FILES) {
          if (machine.initial.includes(rel)) continue
          for (const line of text.split('\n')) {
            const trimmed = line.trim()
            if (/^(?:\*|\/\/|\/\*)/.test(trimmed)) continue
            // A type member (``field: SessionRun``) declares it, not a write.
            if (new RegExp(`^(?:readonly\\s+)?${name}\\??:\\s*[A-Z]`).test(trimmed)) continue
            if (write.test(line)) offenders.push(`${rel}: ${trimmed}`)
            write.lastIndex = 0
          }
        }
      }
      expect(offenders).toEqual([])
    })
  }

  for (const [name, rule] of Object.entries(SINGLE_WRITER)) {
    it(`${name}: written only in ${rule.file}`, () => {
      expect(Object.keys(count(rule.pattern, rule.under))).toEqual([rule.file])
    })
  }
})
