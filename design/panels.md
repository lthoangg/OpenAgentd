# Design: Settings, panels, Automations, Preview and open files

Part of the design system. [`DESIGN.md`](../DESIGN.md) holds the tokens and the map of chapters.

## Panels and management surfaces

**Panels and management surfaces** (Settings, Automations, Chat info,
Keyboard shortcuts, the Computers dialog) are roomier than
the working surfaces. Text stays at the same sizes. They compose the shared
primitives in `components/ui/`:

### The shared primitives

- **Sections.** `PanelSection`: a titled section whose title and description
  sit above its card (see Section cards).
- **Rows.** `PanelRow` is a 56px row with the label and description on the
  left and the control on the right. It stacks below `sm`. Long reference
  lists (shortcuts, tools, connectors, detail facts) use the 44px
  `COMPACT_ROW` with the same layout.
- **Fields.** `Field` puts the label 8px above the control and a hint or
  error 8px below it; grids use 16px columns and 24px rows. Inputs are 32px
  tall. Actions that commit a form go in a footer row, not beside an input.
- **Notices.** States and warnings between sections (a failed server, a
  scanned link, a security caveat, lint results, a failed run) use `Callout`
  (neutral, info, success, warning or error tone). Field errors stay inline.
  A failed load offers Retry next to its message. An unreachable backend is
  the one app-wide notice: `ConnectionBanner`, a slim warning-tone row under
  the header with **Change server**. It shows only after the health check has
  failed its retries (~3s) and leaves without a "reconnected" message.
- **Tokens.** `ui/panel-tokens.ts` holds the type steps (`TEXT`), icon sizes,
  row padding and `OVERLAY_BODY`. Do not hand-roll caps strips, nested cards
  or ad-hoc notice boxes on these surfaces.

### Copy and terms

- **Copy.** Sentence case for titles, labels and buttons. One short
  description per page and per section; long explanations belong in the
  docs, not on the page. Command palette commands are sentence case too,
  in the Keyboard shortcuts sheet's words ("Toggle sidebar", "Show or hide
  the canvas"); only the desktop app's native menus keep Title Case.
- **Technical where the work is, plain where you set up.** The working
  surfaces (transcript, message box, canvas, Usage) are a developer's
  tools, so industry terms stay there: p50/p95, TTFT, tok/s, cache hit, PID,
  exit code, cron, Git's words, tool names, model IDs and span names keep
  their real strings. What they need is a label, a unit and a definition:
  every number has a named label and a unit (`p95 35s`,
  `in 55.8K · out 268`), every column a header, and every term a
  dotted-underline `Term` whose tooltip defines it.
  First run and Settings are the first screens a newcomer reads, so they use
  everyday words: Models (not providers), Connectors (not MCP servers),
  Computer (not server), "Sign in" (not
  OAuth or device code), a folder picker (not a glob), "How does it
  connect?" (not stdio / HTTP / SSE). Settings search and the palette still
  find each page by its earlier word.
  Words that only exist inside this codebase never reach the UI: say
  "this computer" not "builtin", "default agent / agent profile / parent
  agent" not "lead / member / subagent", "summarize" not "compact", `exit 0` not `[Succeeded]`.
  A model on its own shows as `provider:model` in mono
  (`anthropic:claude-sonnet-4-6`); when space runs out the `provider:` part
  gives way first (it ellipsizes), and the full ID is in the tooltip. In a
  list grouped by provider (the model pickers) the group header names the
  provider and each row shows only the model; typing `openai:` still finds
  them. The run chip is the one label: it names the model alone, in sans,
  with the ID in its tooltip (Composer → the run chip).

### Plain words for Remote control

- **Plain words for Remote control.** Adding a device and using your
  computers from anywhere are first-run screens, so every word on that path
  is an everyday one. Shared strings live in
  `components/settings/pages/remote-copy.tsx` (`FEATURE_NAME`,
  `ACCOUNT_DEVICES_PAGE`, `CODE_TIMED_OUT`, `WRONG_NUMBER`, `JOIN_ENDED`,
  `CAN_ADD_DEVICES`, `CANT_ADD_DEVICES`, the setup's step names); the phone shell's
  own messages in `mobile/src-tauri/src/cloud.rs` match them. The account
  site (account.openagentd.dev) uses the same glossary. Remote control has
  one home per platform: Settings → Account devices on the desktop (under
  the Remote control heading, beside Local servers), the account sheet on
  the phone's Computers screen.

  Setting it up is one flow on every device (`AccountSetup`): **Sign in →
  Add this device → Done**, with a step bar. Sign in opens the browser on
  the account page with the sign-in code filled in; on a phone the page opens
  over the app and closes by itself. The account decides the
  second step: a new account saves its recovery code (one Save
  in the desktop app, which goes on by itself; elsewhere, or after a copy,
  two groups typed back); an account with devices approves this one on
  a device that can add devices, with the matching code shown large, and
  "No device to approve with? Use your recovery code" as the one fallback.
  Done on a computer offers to add a phone in place: the offer holds no code
  until "Add your phone" asks for one, which opens the invitation QR at
  once, the same as the list's "Add a device". It stays while the person
  switches windows. "Get the app" on the open invitation swaps it for the
  app's download QR and cancels the invitation; "Show a new code" then asks
  for a fresh one. The two codes are never shown together. The desktop app
  also offers it once, as a notice line after a reply finishes, while the
  account has no phone; either button ends it for good. Scanning goes one
  way: the device already in the account shows the code and the new phone
  scans it (the phone's Sign in sits beside Scan QR
  code); a new device never shows a code for another phone. The roles, a
  recovery code and an invitation link wait under More options.

  | Instead of | Say |
  |---|---|
  | OpenAgentd Cloud, the cloud | Remote control, or nothing at all |
  | signer, approves devices, Can approve other devices, Let it approve new devices | Can add devices (one wording everywhere) |
  | enrollment, pending, roster, joining | wants to join / adding / added |
  | fingerprint, key | Device ID, and only under a Details row or on the step that waits for the browser, where the account page shows it too |
  | relay | nothing on the main path (a Details row) |
  | user code, the code (8 letters) | sign-in code |
  | 6-digit code, code to compare | matching code (only on the fallback that compares one) |
  | the number, 2-digit number | matching number |
  | network key, LAN key | access key (only for the local network) |
  | host, Server dialog (to a person) | computer |
  | device | the actual thing: iPhone, iPad, computer. The account reports an iPhone and an iPad both as `ios`, so a device seen only through the account is an "iPhone or iPad" |
  | Request cancelled. If you didn't start it, someone may be trying to join your account. | Not added. Try again on the device you're adding. |
  | The sign-in code expired | This sign-in code timed out. Show a new one. |
  | That wasn't the number on your phone | Not added: that wasn't the matching number. Try again. |
  | It was cancelled, timed out, or the code was used | Not added: it was cancelled or already used. Try again. |
  | Codes match, Approve, Confirm | Add |
  | This phone cannot approve devices | This iPhone can't add devices. Then the devices that can, by name, or the recovery code |

  "Your OpenAgentd account" stays the name of what a person signs in to. Code
  identifiers, hostnames, API paths and storage keys keep "cloud".

### One name per thing

- **One name per thing.** Workspace (not project or repo), Worktree,
  Rename, Automations (not scheduled tasks), canvas (not Review panel),
  Changes and History (the two Git
  tabs), Side questions, Find file, session (not chat; Chat is the workspace without a folder),
  Computer and This computer (not server; a browser page says "This
  server" of the one it was loaded from), Models, Connectors,
  Default agent / agent profile, Run now, Usage (the spend and trace overlay), Usage
  limits (a provider's quota), Detail: Simple / Full, Summarize, Comment (on
  a Preview page), Needs you / Running / Done / Failed / Can't reach
  (session states). Sending while the agent works is Steer, Queue until
  done or Stop and send, on every device. A failure starts "Couldn't …",
  the button that tries again is Retry, and what cannot come back "can't be
  undone".

### The Settings shell

Settings adds its own shell on top:

- **Layout.** From `md:` up a 240px sidebar of inset 32px rows sits beside
  the page. The open page's row has the fill of the open session in the
  sidebar; the headings over the rows are small muted labels (`text-meta`, subtle), not
  titles. Each page has an `h1` header (`TEXT.pageTitle`, `text-page-title`,
  a description, and right-aligned actions) and a body column that starts
  32px from the sidebar and takes the pane's full width, never centred
  (`SettingsPage`, `PAGE_BODY`); the overlay's own width cap bounds it, and
  a page description keeps the prose measure.
  The save bar spans the pane, with its words and buttons in that same
  column.
- **Pages.** Every page is a row of the sidebar, under a heading for what
  it is about; no page is a list of links to others. **General**:
  Appearance, Session view, Voice, and Desktop app in the desktop app. **Agent**: Model
  providers, Agents, Tools, Permissions, Web search, Memory, Sessions, Workspaces. **Remote control**:
  Local servers (this computer, the ones added by address, the local
  network) and Account devices (the account's computers and phones; shown
  where the server has the account, and always in the desktop and phone
  apps). **Extensions**: Skills, Connectors, Plugins. About sits apart at
  the bottom. The phone's Settings list has the same headings and rows.
  Only an editor (a skill, a connector, an agent) opens with Back to its list. A
  sentence that names a page uses its sidebar name and opens it
  (`SettingsPageLink`); a path names the heading too ("Agent → Web
  search", `pagePath`).
- **Header.** On a desktop there is no title band: "Settings" is the
  sidebar's own heading (a window drag in the desktop app, `useTauriDrag`)
  and Close is a × in the page's top-right corner. A phone, or a window too
  narrow or short for the sidebar, keeps the overlay header
  (`OverlayHeader`) with Back and Done; in dark mode it is `bg-page` with
  no bottom line, so it reads as the card's top.

### Model providers, rows and phones

- **Model providers.** One filter on top searches every provider by name
  and a connected one by its model ids ("large" finds a provider with a
  model of that name, its subline says "1 model matches", and opening it
  shows those models).
  Below it three groups: **Connected** (a key, a sign-in or a running local
  server, shown in pickers), **Hidden from pickers** (connected), then **Add a provider**: the first four and "Show all
  N" for the rest. The group says how a provider stands, so a row adds a
  word only for what is broken ("Key rejected", "Unreachable", in red at the
  right). A provider to add shows Connect there instead. An open provider is a
  card of its own, 8px from the rows around it, so its end is plain. Inside
  it, Docs is a link after the description, and the models get a filter
  only from 11 up. Phones have the same groups.
- **Rows.** A row that opens a page is a `PanelLinkRow`: label, hint, a
  count on the right, then a chevron (the external-link mark for a page
  outside the app). A right-hand chevron always means "opens a page". A row
  that opens details in place is a `DisclosureButton` with the chevron on
  the left, its body in a `Collapsible` (a provider, a plugin folder, a
  tool). A list cut short ends in `ShowAllRow` ("Show all 78"). Lists are
  text only: no icons in rows. A shortcut's key is the button that changes it.
- **Notes.** A page's line under its title, and a row's under its label, say
  what the name does not ("For this device only"), or are left out.
- **Phones.** Settings opens on the list of pages. Each opens full-screen,
  with Back in the overlay header. A skill or connector editor brings its
  own Back, so the overlay's Back hides while one is open: one Back on
  screen.

### Counts, saving, loading, deleting and search

- **Counts.** A group says its size after its name, "Connected
  2", "Skills 3"; nothing for none, and nothing beside a page's name in the
  list, which speaks only when a page needs you ("1 needs sign-in"). One helper (`lib/plural`) writes "1 key"
  and "3 keys".
- **One save rule.** A page of fields keeps a draft and saves from the save
  bar (`SaveBar`: Save, ⌘S, "Discard…" asks "Discard changes?"); when Save
  is blocked the bar says why. The skill and connector editors and Memory
  use the same bar. An editor's header (`EditorSubHeader`) is a page header:
  Back, the name as its `h1`, the Form/Source toggle and errors; Back with
  unsaved edits asks "Discard changes?" as leaving any page does. A switch
  applies at once and its own state is the confirmation, as in the OS's
  settings (no toast); a list action (add a group, hide a provider) saves at
  once and confirms with a toast. Saving a key checks it first and, if the
  check fails, offers Retry and Save anyway.
- **Loading, empty, failed.** Loading is a skeleton (`SettingsListSkeleton`
  for a list). An empty list is an `EmptyState` in its card. A failed load
  is one `LoadError` line, "Couldn't load X." with Retry, the server's words
  behind Details (`SettingsLoadError`).
- **Deleting.** Deleting or removing stored data is a `danger` button whose
  label ends in "…", then a danger `ConfirmDialog` whose button says verb
  and noun ("Remove key", "Delete connector", "Remove device", "Stop
  server").
- **Search.** Every search box reads "Search" (`ui/search-bar`); its whole
  name is its label for screen readers. "Search settings" finds single settings (`settings-index.ts`),
  not only pages; a hit opens the page, scrolls to the setting and focuses
  it. The phone page list has the same field. In a mouse window below
  900px, and any under 768px, the list stands alone with its names and a page
  opens over it, as on a phone (`settings-alone:`).
- **Focus.** Choosing a page moves focus into it.

### Models, Agents and Local servers

- **Long lists are rows, not cards.** Models is one bordered list of
  rows (name, a subline such as "API key · 1 key · 13 models", a status
  chip); a row opens in place. Secondary row actions go in a "More" menu.
- **Agents are files.** Each profile is a file (`agents/*.md`) naming its
  own model; the default agent's `model:` is the default model. Settings →
  Agents shows them as Memory shows pages: the list (where each comes from,
  its model, "N notes" for fields the app ignores, and "Not loaded" files
  with why), and the open file as its highlighted text, saved from the save
  bar. No fields or pickers stand in for the file. A plugin's file is
  read-only; a phone edits one full screen.
- **Local servers.** The same `AppBackendPanel` appears in Settings →
  Local servers and as the Computers dialog (with the account's computers
  added). The dialog is used before the app is ready, from the footer
  health dot, and for scanned connect links. It lists three groups,
  In use (an outlined card), Local servers and Account devices
  (signed out: a Sign in row, or none where the host has no account), and
  its footer holds Add by address and Local servers….

## Automations

**Automations** use the same primitives in the overlay and the canvas's
Automations tab. Spacing there keys off container queries (`@xl:`), not
the viewport, so the narrow dock stays usable. The task list is full-bleed
`divide-y` rows on the rail tone, grouped by workspace under a heading with
its count (the chat's workspace first, then by name). A row's second line
says the schedule, then what matters now: "a run waits on you" (with the
Needs you chip), "running now" (with the Running chip and its spinner),
"paused", how the last run went, or the next run. A
task's detail reads, in order: the header (name; schedule · workspace; Run
now, Edit, ⋯), the failed-run callout, a Status strip (Status, Next run,
Last run, Runs), **Recent runs** (the newest five, each with its status
mark and age, opening its session; then Show all N), Does (the prompt),
**Where and when** (Workspace, Replies go to, Time zone) in one card, and a
muted "Created … · edited …" line. A task that replies in one session shows
that session ("Every run replies here") in place of Recent runs, and a task
that has not run shows neither. The schedule is said in
words wherever a cron expression has them ("weekdays at 09:00"); the
expression itself shows in Full detail, or when it has no wording. The form
is two pages: three questions (What should it do?, When?, Where?) and where
the reply goes, then More options (Name, Stop after, Time zone, Session ID).

### On phones

On phones (`useIsMobile`) the overlay header carries the title and Back, so
the detail and create panes drop their own title and close button. Run now
and Pause move to a bottom bar of labelled buttons, form footer buttons go
full width, and long detail values (workspace path, session ID) stack under
their label instead of truncating behind a hover tooltip. Task rows hide
their inline actions on coarse pointers, because the detail and the
long-press menu already offer them.

## Preview and open files

**Preview** shows one local site (a server on this computer). A workspace
file is not in it: an .html file opens as its page in a file tab, like a .md
file, so several stay open. The agent works in a page of its own, out of
sight; nothing it does opens, moves or resizes the user's.

Preview's bar has five controls: Back, Refresh, the address, Comment and "⋯"
(Forward, the page's width, Open in your browser). On a phone the bar is at
the bottom with the address as a pill above the other four. While the page is
read downward it shrinks to one line naming the page (and its errors);
scrolling up or a tap brings the tools back. It stays whole while commenting
or with the errors open.

### An open file

- **The bar** has the file's path, how it is shown (**Page** or **Rendered**,
  and **Source**), Comment, and "⋯" for the rest. A file that reads one way
  keeps its actions as icons. On a phone the bar's "⋯" holds all of it and
  Comment sits at the foot of the file.
- **A page** loads the first time its tab shows and keeps its state while the
  tab is open. It reloads in place, at the same scroll position, when it or a
  style, script or picture beside it changes. A link to another page of the
  workspace opens in the same tab, with Back. A link to a line
  (`page.html:40`) opens the source there. Where pages cannot run (a browser
  on another device), the tab shows the source and says why.
- **The tab** says the file's name, and is never the reusable italic one: a
  page replaced would lose its state.

### The tab and the address

- **The Preview tab** says the page's `<title>`; without one, the server's
  host. A new tab opens the address the chat named last, else the last one
  opened here, else `localhost:5173`.
- **Nothing to show.** When nothing answers at the address, or the page
  could not be opened, the tab says why and lists up to six addresses to open
  instead (the address field's groups, in order).
- **Address.** At rest it leads with the server's host, the path muted after
  it and cut from its start; going to an address leaves the field, as in a
  browser. Focused, the whole address, selected, over two groups of eight rows
  at most: **Mentioned in this session** (from the messages and the agent's
  `preview` calls, newest first) and **Recent** (per workspace, on this
  device). An address shows once, in its first group. Typing filters both;
  ↑ ↓ and ↵ choose. On a phone the list opens upward in 44pt rows. A
  workspace file typed here opens as its file tab; a public site is refused in
  place.

### Commenting and errors

- **Comments work the same on a page and on a document**: on an element of a
  page, or on selected words of a rendered .md file (and of a plan). They
  collect under it, and **Send to agent** puts them all in the message box as
  one chip, unsent; its × gives them back. Comments on words are marked in the
  text and kept with the file until sent, through a closed tab and a restart.
  One whose words are gone stays in the list, without its mark.
  The same words in several places are told apart, in the mark and for the agent.
- **Commenting on a page says it is on.** While picking, a line in the notice
  slot reads "Click an element to comment" (Tap on a phone) with Esc and
  **Done**; on a phone it sits just above the bar. On a document, Comment with
  nothing selected says "Select text to comment".
- **The list.** A click on a comment brings its place into view. On a page,
  Clear and the × on one comment answer with a toast and **Undo** (10
  seconds), not a dialog. Add comment shows its keys (`⌘↵`) where there is a
  keyboard. On a phone a page's list is one row ("3 comments ▴") that opens,
  with Clear inside, and Send to agent returns to the chat, where the comments
  are.
- **Errors.** A "N errors" chip, at the end of the address or in a file's bar,
  lists what the page logged as errors since it loaded, the newest in view
  until the list is scrolled up. **Send to agent** puts the last 20 and the
  page's address into the composer as a paragraph, unsent, and returns a phone
  to the chat. Warnings and other output are not shown.

### Size

"⋯" lays the page out to fit the panel (its size beside it), or as a phone, a
tablet or a desktop. A fixed size draws a caption under the page, "390 × 844 ·
62%" (the scale is left out at 100%).
