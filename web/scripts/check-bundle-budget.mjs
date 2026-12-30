import { readFileSync, readdirSync } from 'node:fs'
import { basename, resolve, dirname } from 'node:path'
import { gzipSync } from 'node:zlib'

export function budgetFailures(sizes, limits) {
  return Object.entries(limits).flatMap(([name, limit]) =>
    sizes[name] > limit ? [`${name}: ${sizes[name]} bytes exceeds ${limit}`] : [])
}

export function measureBundle(directory) {
  const assets = resolve(directory, 'assets')
  const parser = new Bun.Transpiler({ loader: 'js' })
  const chunks = new Map(readdirSync(assets).filter((name) => name.endsWith('.js'))
    .map((name) => [resolve(assets, name), readFileSync(resolve(assets, name))]))
  const html = readFileSync(resolve(directory, 'index.html'), 'utf8')
  const pending = [...html.matchAll(/(?:src|href)="\/assets\/([^"?]+\.js)"/g)]
    .map((match) => resolve(assets, match[1]))
  if (!pending.length) throw new Error('No startup JavaScript found in production HTML')
  const eager = new Set()
  while (pending.length) {
    const path = pending.pop()
    if (eager.has(path)) continue
    const source = chunks.get(path)
    if (!source) throw new Error(`Missing production chunk: ${path}`)
    eager.add(path)
    for (const dependency of parser.scanImports(source.toString())) {
      if (dependency.kind === 'import-statement' && dependency.path.startsWith('.')) {
        pending.push(resolve(dirname(path), dependency.path))
      }
    }
  }
  return {
    eagerChunks: [...eager].map((path) => basename(path)),
    eagerBytes: [...eager].reduce((total, path) => total + chunks.get(path).length, 0),
    eagerGzipBytes: [...eager].reduce((total, path) => total + gzipSync(chunks.get(path)).length, 0),
    largestChunkBytes: Math.max(...[...chunks.values()].map((source) => source.length)),
  }
}

// Surfaces kept out of the startup path (`web/src/lib/lazy-surface.tsx`):
// each loads on first use or while the app is idle after it starts. A static
// import from startup code would quietly put it back; this check fails then.
export const LAZY_SURFACES = ['SettingsModal', 'TelemetryOverlay', 'settings.plugins', 'SchedulerPanel', 'SchedulerDockView', 'MCPAppResult', 'RunPicker', 'PlanTabView', 'ResultTabView', 'TerminalFindBar', 'TerminalSubPanel', 'CommitTabView', 'AppBackendDialog', 'SessionMcpServers', 'KeyboardShortcutsSheet', 'ServersScreen', 'DiffTabView', 'RelocateWorkspaceDialog', 'ScriptView', 'WorkspacePanel', 'DashboardView', 'PhoneDashboard', 'MermaidBlock', 'DesignFeedbackViews', 'PlanCommentsViews', 'OpenWorkspaceView', 'ApprovalCard', 'TranscriptFind', 'MissingFolderBanner']

// The startup path loads everything not behind a dynamic import. History:
// features had grown it from 2.37 MB / 705 kB gzip (early October) to
// 2.654 MB / 810 kB with a 1.98 MB index chunk (v3.34.0), each release
// raising this budget. Moving Settings, Telemetry, the scheduler and MCP app
// results (with the MCP SDK) behind `lazySurface` cut it to 2.021 MB /
// 641 kB with a 1.17 MB index chunk. Limits sit just above that. A new
// surface that is not needed on the first screen belongs behind
// `lazySurface`, not in a raised budget; `bundle-budget.test.js` keeps the
// limits under the pre-split size. The gzip limit took 1 kB more for the
// dependency bumps after v3.35.0 (measured 645.5 kB in CI). v3.36.0 took
// 2.050 MB / 655.3 kB: the readability pass on the chat UI (shared chip,
// term, meta-row and confirm-dialog primitives, tool-row summaries) and the
// markdown frontmatter table, all on the first screen.
// v3.38.0 took 2.056 MB / 657.6 kB: cross-window unread sync, the model name
// on text-less replies, and the web dependency bumps.
// v3.39.0 takes 2.063 MB / 660.0 kB with per-profile usage state and
// per-backend cooldown isolation. Keep a small margin for this feature.
// v3.40.0 (the UX pass: run deck, split Review panel, header caps) reached
// 663.3 kB; the run picker, opened from the deck and never on the first
// screen, moved behind lazySurface instead of a raised budget (660.4 kB).
// Review panel panes and tab dragging then reached 666.0 kB; the Plan and
// Goal tabs, which show only once opened, moved behind lazySurface (652.0 kB).
// v3.42.0 (terminal reattach, quotas, lead navigation) reached 661.5 kB; the
// terminal pane and the commit tab, shown only once opened, moved behind
// lazySurface (656.1 kB).
// v3.48.0 (the phone stack: Sessions, push and swipe, sheets with detents,
// iOS alerts) reached 673.6 kB; the Server dialog (with the network-access
// card and QR code) and the task list, opened only on demand, moved behind
// lazySurface (658.8 kB). Making the Review panel's Git and file views lazy
// did not help: Rolldown merged the shared file viewer into a startup chunk.
// The compact phone composer and the run picker's limits then reached
// 662.3 kB; the "+" menu's MCP server list, shown only once "+" is open,
// moved behind lazySurface (659.8 kB).
// v3.49.0 (phone density tokens, the Servers level, the composer swipe and
// the reading-column review footer) reached 661.5 kB; the Keyboard Shortcuts
// sheet, opened only with ⌘/, moved behind lazySurface (655.9 kB).
// The P1 phone work then reached 667.6 kB. On-demand cards (plan review,
// goal check, questions) render blank for a moment on first use, so they stay
// eager and the budget rose instead: the experience wins over a few kB.
// The desktop UX pass (pinned question and plan, run bar, offline send gate,
// grouped search, revert file list, MCP sign-in chips, side-by-side diff)
// reached 680.4 kB; the Diff tab, shown only once opened, moved behind
// lazySurface (679.5 kB). Making the Git and file views lazy again cost more
// than it saved (681.1 kB), and the rest sits in the composer, sidebar and
// transcript, so the gzip limit rose.
// v3.50.0: the OpenAgentd Cloud account UI added about 2.5 KB gzip of eager JS (684.5 kB).
// v3.51.0 merged the cloud sign-in, Locate folder… and the server update and
// went 758 bytes over eagerBytes; the Locate folder… dialog, opened only for
// a workspace whose folder is gone, moved behind lazySurface, and the server
// update's API calls load on the first update.
// v3.52.0 (notification taps and links on the right computer, feed replay
// after a reconnect) went 2.3 kB over eagerBytes; the tap queue and server
// tokens, used only once a notification or widget is written or tapped, load
// on first use (2.112 MB / 685.5 kB). The rest (resuming the event feed and
// reading the link that launched the app) runs at startup, so the limit rose.
// v3.53.0 (your computers in ⌘K, the route watch at launch, the health
// check's timeout, the old access key kept to its own server) went 12 kB
// over eagerBytes; the palette's account reads stopped pulling the account
// API and approval code into startup (`queries/cloud-light`, 2.120 MB /
// 688.8 kB). The rest runs when the app starts, so the limit rose.
// v3.54.0 (the app sweep: a computer's own name in the status bar, the
// palette and the lists, controls at the touch-size rule, the branch line of
// the Delete worktree dialog, a failed turn's error after its retries) went
// 4.5 kB over eagerBytes. Reading the name of the computer in use, which
// nothing on the first screen waits for, loads after startup (2.126 MB /
// 691.2 kB). The rest is drawn on the first screen or decides what it
// shows, so the limit rose.
// The limits then stopped sitting just above the measured size: a few
// hundred bytes of headroom failed the build on ordinary changes. They now
// leave about 3.5% (2.125 MB / 690.4 kB measured), so the check catches a
// surface pulled back into startup, not a reworded string.
// v3.57.0: the `script` tool row took the index chunk 2.0 kB over
// largestChunkBytes; the body of an open script row, shown only once the row
// is opened, moved behind lazySurface (1.177 MB).
// v3.58.0: work since v3.57.0 (connector gallery, deep links) took the index
// chunk to 1.183 MB, 3.3 kB over. It sat just above the measured size, so it
// now gets the same ~3.5% headroom as the startup limits.
// v3.59.0 (the state machines and their tables, the secret request card,
// plan comments sent as a message, the visible loading states) took the
// startup path from 2.182 MB / 712.1 kB at v3.58.0 to 2.211 MB / 721.7 kB,
// nearly all of it in the index chunk (1.211 MB). It is the transcript, the
// composer and the session's run state, all on the first screen, and the
// cards for questions and secrets stay eager for the reason above. The
// limits rose to the same ~3.5% headroom.
// v3.66.0 (clickable bare URLs in replies and prompts, clickable commands in
// the waiting line and end report) reached 2.280 MB / 747.4 kB, 0.4 kB over
// the gzip limit, with a 1.250 MB index chunk. The command output tab itself
// already sits behind lazySurface; the rest is drawn in the transcript and
// composer on the first screen, so the limits rose to ~3.5% headroom again.
// v3.67.0 (2.190 MB / 732.7 kB, a 1.171 MB index chunk): the review dock
// moved behind lazySurface (693.9 kB), framer-motion's animation features
// load after startup through LazyMotion (664.4 kB), and startup code parses
// with zod/mini instead of all of zod (1.939 MB / 653.8 kB, a 977 kB index
// chunk). The limits came down to ~3.5% headroom over that, so pulling any
// of them back into startup fails the check.
// Sidebar agent folds (the chip, agent rows, auto-unfold and their event
// handling, all on the first screen) went 0.4 kB over the gzip limit
// (677.0 kB). Making the fold lazy made Rolldown merge the shared
// session-queries chunk into index and cost more, so the gzip limit rose 1 kB.
// The start-up and plan-approval machines (a start that hangs reaches the
// recovery screen; one approval at a time) went 0.3 kB over eagerBytes
// (2.006 MB). Both run before or on the first screen, and the build of each
// commit showed no other module moving into startup, so eagerBytes rose 1 kB.
// The Dashboard (after v3.67.0) added 3.6 kB raw / 1.2 kB gzip to startup
// (2.010 MB / 678.4 kB).
// Its view loads behind lazySurface (`DashboardView`); what stays on the
// startup path is the glue the first screen needs: the sidebar's Dashboard
// row (1.3 kB, it reuses an icon and the active-sessions query already
// there), the /dashboard route in the layout, the ⌘K entry and the live
// `now` patch on the global feed. The limits rose by that much.
// Skill forms added 1.7 kB raw / 0.6 kB gzip (2.0118 MB / 679.2 kB, the
// index chunk 1.0129 MB): a pick in the `/` menu, a bare `/name` and ⌘K's
// Skills group open a form, so that glue, the form store and the
// `chat.command_files` check load at startup; the form itself is lazy
// (`LazySkillForm`). The limits rose by that much.
// The phone's Dashboard added 2.0 kB raw / 0.8 kB gzip (2.0127 MB / 679.6 kB,
// the index chunk 1.0143 MB). The screen and its touch cards are lazy
// (`PhoneDashboard`); the Sessions row, the third level of the phone stack
// and the chat's ‹ Dashboard are drawn or decided on the first screen. The
// row reuses the list end's row instead of a styled copy (0.4 kB less), and
// opening a card's plan or changes lives in the lazy actions, not the chat.
// The limits rose by that much.
// ⌘K's plugin shortcuts, plugin settings entries and the user's command
// files added 0.7 kB raw / 0.2 kB gzip (2.0134 MB / 680.2 kB). The keymap
// code stays lazy: `KeymapSync` hands the palette its labels through a
// small store (`usePluginKeysStore`). The limits rose by that much.
// Keeping the user's app shortcuts on the device added 0.4 kB raw / 0.2 kB
// gzip (2.0138 MB / 680.3 kB): without it a rebound key kept its default
// action until the keymap loaded after the first screen.
// Refusing copy, paste, undo and quit keys and matching a rebound letter by
// its keycap added 0.1 kB raw / 0.14 kB gzip (2.0141 MB / 680.5 kB). It is in
// the parser that applies those kept shortcuts at startup, so the limits rose.
// Long Dropdown menus scrolling inside the visible screen added 0.3 kB raw
// (2.0144 MB): every Dropdown is drawn by startup code, so eagerBytes rose.
// Shortcut hints on buttons added 1.8 kB raw / 0.75 kB gzip (2.0163 MB /
// 681.4 kB): `withShortcut`, `aria-keyshortcuts` parsing, `useShortcutHint`
// and the `IconButton` / `CloseButton` props run on the first screen's
// buttons, so the limits rose by that much.
// Install links (`openagentd://plugin/<id>`, `/settings/plugins?install=<id>`)
// added 0.9 kB raw / 0.24 kB gzip (2.0153 MB / 680.9 kB, the index chunk
// 1.0146 MB): the deep-link case, the settings route reading `install` and
// the store field the marketplace reads run before Settings loads. The
// install dialog and Remove plugin are in the lazy Plugins page, and the
// remove request moved out of the shared client. The limits rose by that much.
// A lead's fold showing its newest five agents with Show more / Show fewer,
// and session lists kept due for a refetch after a row patch, added 0.9 kB
// raw / 0.55 kB gzip (2.0162 MB / 681.5 kB, the index chunk 1.0156 MB). Both
// are the sidebar and its event handling on the first screen, so the limits
// rose by that much.
// The Dropdown scroll, shortcut hints, install links and the sidebar fold
// were each measured alone; together they measure 2.0177 MB / 682.2 kB
// raw / gzip, so the limits rose to that.
// `tauriDownload` saying whether the file was saved (the recovery code's
// Download reports it) added 20 bytes raw to the index chunk (2.0177 MB,
// 1.0156 MB); the shared download helper is startup code, so the limits rose.
// The static theme wash added 39 bytes raw to the index chunk: the docked
// composer's `data-composer-dock` marker and the phone loading skeleton's
// opaque header are startup code, so the limits rose by that much.
// The treg search source (its settings row, key field, cost note and the
// settings index entries that name it) added 13 bytes to startup and to the
// index chunk; the row is drawn in Settings and the settings index is read at
// startup, so they stay eager. With the theme wash it measures 2017772 bytes
// (index chunk 1015672, 682207 gzip on CI) on Bun 1.4.0; the limits leave a
// few bytes of slack for Bun 1.4.4, which measures 2 bytes more.
// Folding automation runs in the sidebar added 5.3 kB raw / 1.6 kB gzip
// (2023088 bytes, 683809 gzip, the index chunk 1020565): the run-count chip,
// the runs fold and its query, the "Task · Run N" title and the event
// handling that re-reads a folded list. They are the sidebar and its feed
// on the first screen, as the agent fold above, so the limits rose by that much.
// The Automations rework added 0.2 kB raw / 0.4 kB gzip to startup
// (2023325 bytes, 684201 gzip): the task's run state in the shared task
// types and summary, which the Sessions screen's Automations row reads at
// startup. The list and detail stay in the lazy SchedulerPanel chunks.
// Workspace group sections and the "N older workspaces" fold left startup
// 0.2 kB smaller raw but 29 bytes larger gzip (2023143 bytes, 684230 gzip):
// the sidebar's tree on the first screen, so the gzip limit rose by that much.
// The phone terminal rework (steering the cursor, the ⋯ key, a second page
// of keys with Ctrl/Alt lock, pinch for text size; the line field gone) added
// 0.1 kB raw / 0.1 kB gzip to startup (2023459 bytes, 684319 gzip): the
// terminal's touch and key code that the startup chunk already carried.
// The Preview console's Send to agent added 0.1 kB raw / 0.1 kB gzip to
// startup (2023590 bytes, 684419 gzip): the chat's handler that puts the
// errors into the composer and returns a phone to the chat, and its props
// through the canvas. The console itself stays in the lazy Preview chunk.
// Dropping the .html file tab's rendered view (pages render in the Preview
// tab) moved the theme preference modules out of the index chunk into two
// small startup chunks of their own, which costs 1.1 kB raw / 1.0 kB gzip of
// chunk wrapping (2024678 bytes, 685436 gzip); the code itself is 0.15 kB
// more (Open in Preview, and chat links to a page opening it there).
// One owner for every phone swipe (the shared left-edge back swipe, the canvas
// going back by it, a swipe inside a sheet ignored, a revealed row shut by a
// tap elsewhere, Back closing a search first) added 1.6 kB raw / 0.43 kB gzip
// (2026308 bytes, 685863 gzip): the phone stack and the chat's gestures run on
// the first screen, so the limits rose by that much.
// Android Back through the shell (the page says what Back does next and its
// top page follows the predictive back gesture; the Android-only half loads
// lazily) and the viewport's re-measure on rotation added 1.1 kB raw /
// 0.41 kB gzip (2027460 bytes, 686273 gzip) to the first screen.
// One way to close every phone sheet (a pull on the bar or the content of a
// full sheet, shared with the bottom sheet) and the sheets' shared title added
// 0.45 kB raw / 0.1 kB gzip (2027910 bytes, 686403 gzip) to the first screen.
// The phone audit's status and wording fixes (a stopped turn's mark in the
// transcript, toasts placed above a phone's composer, the canvas list's
// computer group, Needs you said once) added 2.8 kB raw / 0.41 kB gzip
// (2030261 bytes, 686712 gzip); the notification prompt loads lazily.
// Merged with the Settings half of the same audit (one bar for every pushed
// page, form sheets, the provider page) and the tap-safe keyboard collapse:
// 2034366 bytes, 688170 gzip, largest chunk 1021734.
// The hosted model's offer (`HostedModelOption`, its account calls and cache
// scope) loads only when the server has it on. What stays in startup is the
// card's lazy wrapper, the readiness rule and the provider kind: 737 bytes raw
// and 217 gzip, so the limits rose by that much.
// Dropping its data when the account changes (`queries/hosted-account`) has to
// run at startup, with no card open; it shares the usage cache's chunk, which
// Rolldown then folds into the index chunk (1.0236 MB; the same bytes were
// already in startup): 2.0195 MB / 682.4 kB. It also takes the hosted model's
// models out of the held registry and puts back what a cancelled read leaves
// in error, so the limits rose to 2.0201 MB / 682.7 kB.
// A stopped run that counts down to the hosted model's reset (`useNowMs`,
// now in hooks), leads with Switch model while the hosted model refuses, and
// has Copy details, with the reset time kept on the error block: the stop
// card takes the composer's place, so it is startup code. With the rename to
// "hosted model" that added 1.7 kB raw / 0.6 kB gzip (2.0217 MB / 683.2 kB,
// the index chunk 1.0253 MB), so the limits rose by that much.
// Sharing "Reply in chat" with the transcript, so the error the stop card
// shows is said once and comes back to the transcript with the box, added
// 244 bytes raw / 154 gzip to the index chunk.
// The hosted model's one-time allowance ("About 62M of 100M tokens left",
// "Ends in 18d") and its ended refusal added 459 bytes raw / 210 gzip
// (2.0224 MB / 683.6 kB, the index chunk 1.0256 MB): the tray popup's
// providerView is its own entry (375 bytes), the usage schema is read at
// startup (60), and the stop card's refusal codes are startup code (18), so
// the limits rose by that much.
// Rebased onto the Settings audit and the swipe and sheet work above, the
// hosted model measures 2038982 bytes, 689958 gzip, largest chunk 1031649.
// Refreshing the Automations list when a run ends or waits is startup code
// (the global event stream): 2039103 bytes, largest chunk 1031761.
// The reliability work (a failed panel kept in its own area, the silence check,
// "Not sent yet", palette and approval announcements) went 0.5 kB over
// eagerGzipBytes. The cards for Preview comments and plan comments, drawn only
// in a message or draft that carries them, moved behind lazySurface instead,
// as pasted text did.
// Taking back a cut reply's text before its retry went 107 bytes over
// eagerGzipBytes; the Open workspace… dialog, drawn only once opened, moved
// behind lazySurface instead.
// The Dashboard's clock and unread chats went 29 bytes over eagerGzipBytes;
// the Create worktree dialog, drawn only once opened, moved behind
// lazySurface instead.
// Holding the reader's place by hand (`useReadingHold`) went 0.9 kB over
// eagerGzipBytes; the approval card, drawn only when a tool call waits
// for one, moved behind lazySurface instead.
// Following the end of a chat, the audio player and stream re-attach fixes
// went 1.1 kB over eagerGzipBytes; the Find in session bar, drawn only once
// opened, moved behind lazySurface instead.
// oxc-transform-react 0.164.0 compiles the same startup code to 2026361
// bytes, 693557 gzip (4.7 kB more gzip than 0.163.0; raw and the largest
// chunk stayed under their limits). A compiler change, not a surface to move,
// so the gzip limit rose by that much.
export const LIMITS = { eagerBytes: 2_039_140, eagerGzipBytes: 694_500, largestChunkBytes: 1_031_800 }

/** Each lazy surface must have a chunk of its own, outside the startup path. */
export function lazySurfaceFailures(directory, names = LAZY_SURFACES) {
  const chunks = readdirSync(resolve(directory, 'assets')).filter((name) => name.endsWith('.js'))
  const eager = new Set(measureBundle(directory).eagerChunks)
  return names.flatMap((name) => {
    const own = chunks.filter((chunk) => chunk.startsWith(`${name}-`))
    if (!own.length) return [`${name} has no chunk of its own; keep it behind lazySurface`]
    return own.some((chunk) => eager.has(chunk)) ? [`${name} loads with the startup path; keep it behind lazySurface`] : []
  })
}

if (import.meta.main) {
  const dist = resolve(import.meta.dir, '../dist')
  const { eagerChunks: _chunks, ...sizes } = measureBundle(dist)
  console.log('Production JavaScript budget:', sizes)
  const failures = [...budgetFailures(sizes, LIMITS), ...lazySurfaceFailures(dist)]
  if (failures.length) {
    console.error(failures.join('\n'))
    process.exit(1)
  }
}
