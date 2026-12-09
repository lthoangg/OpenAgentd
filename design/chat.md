# Design: transcript and composer

Part of the design system. [`DESIGN.md`](../DESIGN.md) holds the tokens and the map of chapters.

## Transcript rows

**Transcript rows** (`ui/meta-row.tsx`): tool calls, reader steps and file
operations share one row: the content on the left and a right-aligned 96px
meta column of tabular mono numbers (`33 ms`, `2.4 s`, `exit 1`), so values
line up down the transcript. 28px, 36px on touch. No icon gutter: the real
tool name in mono leads (`shell`, `read`, `team`), then the target in
mono, then a short result summary in muted sans. A file edit's lines
added and removed (`+12 −3`) follow its target; its time stays in the
meta column. A running row says so
with no word: a light sweeps over its name and target (`oa-shimmer`, one
run of words so the sweep crosses both at once), as over a running call
inside a script, and the meta column's timer counts. A 6px live mark
(`ui/live-mark`: a still ink dot with a ring breathing out of it) leads
a phone's run bar above the composer and the waiting line while something
is coming back (that line is a pill on the keycap wash). Its list is a
menu: one wash covers a row and its quiet Stop, and a running chat or
command shows the mark and "Running" in muted text, not a spinner chip;
only Needs you keeps a chip. The sidebar keeps its spinner.
The Working row of a folded turn has no mark: "Working" (sans, the step
after it in mono) says it in words.
A failed row shows its summary in error colour and an `exit 1` or
`error` chip. Rows without details render as a `div`, not a button.
What a command printed is coloured as well as the command (`utils/output-highlight.ts`):
error words red, warnings orange, ok and passed green, numbers and
durations, and `+` / `-` / `@@` lines only when the output is a unified
diff; prose and numbers inside paths stay plain, and output past 64 KB is
left plain. A file path in it is a link that wraps with its line.
A delegated agent's row is a button to its session, with its state in words
(Running, Done, Failed, Needs you, Stopped) and a live clock. A team
call carries its "open it" control in its own row, never on a
row under it: a small chip after the target (the agent's state, or
**Open**) with ↗. The row is a button, so the chip is drawn in it and a
visually hidden button beside the row serves keyboard and screen readers,
its focus ringing the chip. A tool section
header (arguments, command, output) is a `button` with `aria-expanded`; its
Copy is a sibling, always visible, and says "Copied" for a moment.
A tool row has no tooltip: what its title cuts short (a long URL, query or
pattern) is the first line of the open row. Its menu (right-click, long
press) only opens files: **Open** `path` for each file a `patch` left in
place (no deleted file; a moved one at its new path) and the file a `read`
read, at the line it started from (`ToolCall/fileTargets.ts`), into the
canvas. Other tool rows open no app menu; Copy is the open row's.

## Turn footer

**Turn footer** (`AssistantTurnFooter.tsx`): under the last finished answer
the actions show at rest as muted 24px icon buttons (13px lucide icons, the
same size as the prompt's Edit and Copy): Copy · Edit prompt,
then the files pill (`FileDiff`, count, `+a -d`). Their words are the
names and tooltips. On a phone the footer and the prompt's actions are drawn
28px and close together, so the row fits an iPhone mini; `touch-hit` keeps
each a 36px target. Older answers keep Copy and the meta line. An
action that cannot run now stays visible, dimmed (`aria-disabled`, so it
keeps focus), and its tooltip says when it can. The meta line names the
model and the account the turn ran on. The files pill opens the
files the turn edited (in Simple and in Full), each opening its diff.

## Cards in the transcript

**Cards in the transcript** (a question, a plan review, a goal claim, a
waiting or stopped turn, the undo notice): one `border-subtle` frame, no
icon before the title, nothing framed inside. The decision sits on the card:
a question has only **Back** and **Next**, with **Send** in Next's place on
the last (or only) question (unanswered questions go out as skipped, the
caption says how many) and keys 1–9 for its options. A plain question says
beside its caption that it "Expires after 4 minutes without a reply";
once it has, the card reads "Expired without a reply" and still lists the
question (what then happens is Settings → Sessions → Questions). A
confirmation or a plan review shows no expiry. A plan review is the
exception: its card shows the outcome and **Open plan**; while the review is
open it is one line (**Needs you · plan rev N**, and **Open plan** only while
nothing else shows the plan), because the decision is elsewhere: only in
the Plan tab's footer, whose hint names ⌘↵ / ⌘⇧↵ (they answer only while
the tab is on screen, never from the chat box). The chat box stays a chat
box; above it one line, **Needs you · plan rev N** · the plan's title ·
**Open plan**, steps aside while the tab is on screen. The answers
are **Approve** (or **Approve and keep going (N turns)** while a goal would
start, its turns behind its ⌄) and **Reply in chat**, which moves the comments to the chat
box as a chip, sent as a normal message with a **Plan comments** card. A waiting or
stopped turn says why and since when, lists its ways forward and has
**Copy details**. Content text in cards is at least 12px (`text-xs`);
`text-meta` is for chips and meta lines.

On a phone the Plan tab's answers are two full-width 44px buttons under the
thumb (`PlanPhoneAnswers`): the left one sends the comments from the plan
(**Send comment**, **Send N comments**) or, with none, is **Reply in chat**
(with comments, Reply in chat is in the plan's ⋯); the right one is a split
**Approve ⌄**. Its main part answers in one tap; its ⌄, a 44px target of its
own, opens a sheet with Approve, **Approve and keep going (N turns)** and
the turns. There is no hint line and no turns row: Approve says why it
waits in its own description. Approving plays the success haptic once the
server took it. The page's bar says the plan's status (**Canvas · Plan ·
rev N · Needs you**) and holds its ⋯, so the tab has no toolbar row, and
one open tab has no tab strip under the bar.

## Touch menus

**Touch menus.** A long press on a link or a `patch` / `read` row (Open the
file) opens the same items as right-click, as a bottom sheet with a
light haptic, the app's own sheet in the iOS and Android apps alike, and so
is a session row's menu. On touch, holding an agent's reply opens "Actions
for reply" with a medium haptic: Copy, Select text (its text stays out of
the system selection until then), Retry (the latest turn only) and Details.
Your messages, code blocks and other tool rows have no app menu, on desktop
or touch, and neither does a reply on desktop: they keep the system menu
and native text selection, and their Copy / Edit buttons.

## Composer and run deck

**Composer and run deck** (`components/composer/`): the composer is docked at
the foot of the chat column on every screen, in the column's flow (never
floating over the transcript), up to the 768px prose measure, always open:
no drag, no collapse, no saved position. It is one framed field (one
`border` hairline that steps to `border-strong` on focus, no shadow; a
14px `rounded-composer` corner); nothing inside it has a border. The empty
box opens four lines tall in the desktop new chat, three in a phone's new
chat, two in a phone chat and one in a desktop chat (`minLines`). The
message box grows to six lines, then scrolls inside. Its own scrollbar stays
hidden (it would narrow the text under the highlight mirror), so from a
pointer a 3px thumb just past the text's right edge shows the scroll; a
phone keeps the system's indicator. Under the text sits the run deck, which
says how the next message runs:

```
[+•] [Build]          (ring 42%) [model · Level · Account ▾] [Send]
```

Every control in the deck is one height, the same steps as Send: 28px on
desktop, 32px in a narrow mouse window, 36px on touch. A phone keeps the
composer compact: its controls stay 36px (the deck's "+" skips the phone's
Button floor), Send is a 32px circle, and `touch-hit` grows their touch
area to 44px; on a phone the ring and the run chip sit by the mode, away
from Send; the message
is 15px and the deck's labels 13px, the phone scale's Default steps. All
are rounded `rounded-control` (10px) but Send, a full
circle. The context ring keeps its percentage on a phone too: a near-empty
ring alone reads as an unticked radio button. With a mouse, the
stacked chip (below) is 36px: its two lines need it.

- **"+"** opens the add menu: Attach, Mention a file, Snippet, Side question
  and, once the agent has one, Connectors (state in words, Sign in,
  on/off) under them on the sidebar wash. The deck has no connector
  button: while one needs the user, "+" carries a 6px dot in the orange
  text tone (its description names the connector) and opens at that
  section.
- **Build/Plan** is one toggle button naming the mode in force; a tap (or
  ⇧Tab in the message field) switches to the other. Build, the default, sits
  on the keycap wash; Plan takes the amber warning pair, so you always know
  you are planning. Both
  words hold the slot, so a switch moves nothing beside it. A switch queued
  behind a running turn is italic until it applies. Plan mode changes the
  placeholder to say the agent reads and proposes without editing.
- **The run chip** names the model in sans (`claude-sonnet-4-6`), a label
  rather than an ID to copy, then the thinking level and a pinned account in
  words. The `provider:model` ID is in mono in its tooltip
  (`anthropic:claude-sonnet-4-6 · Change (⌘.)`, hidden while the picker is
  open), in its accessible name with the shortcut, and in the picker. A long
  model name gives up its start (`…sonnet-4-6`), since models differ at the
  end, everywhere a model is named; a phone shows that end alone. Under 520px
  of composer width (container query) the chip stacks into two lines.
- **The run picker** (⌘., `/model`, `/think`, the palette's "Model and
  Thinking…") is one pane for all three: the model search and list, then a
  band under a hairline titled "For <model>": the checked model, or the row
  the keys move to (never the pointer's, which crosses the list on its way
  down). A level picked for another model picks it first. Its **Thinking**
  is a full-width segmented control on its own line, every level by its
  whole name (Default first while the model decides, the agent's level named
  its default); its **Account** row names the account in use with its quota
  and opens the provider's accounts as a menu beside the picker, so the
  picker never changes height (open from the start while one is signed out;
  a pick or Escape closes only the menu). A click on a model picks it and keeps
  the picker open while it has levels or accounts; a model with neither is
  picked and closes. Keyboard only: ↑/↓ and Enter pick a model and close;
  ⌥←/⌥→ (Alt elsewhere) step the highlighted model's level from the search,
  picking it first; Tab reaches Thinking (←/→, Home/End, 0–9 by position,
  Enter closes) and then Account. On desktop the search names ↑↓ ↵ and the
  foot the band's keys (⌥←→ thinking, ⇥ account when it has one, Esc close).
  `/think` opens with the keys on the checked level. A level saves 300 ms
  after the last arrow, one save for several presses, and closing sends one
  still waiting. No Reset or Make default: the agent's own model and level
  save no override. A popover on desktop and tablet (30rem). On phones a
  bottom sheet titled "Model": the accounts are a group under the models,
  Thinking ("Thinking for <model>") is pinned under the list at the phone's
  control height, and Mode sits under it. Every pick saves on the session; a
  refused save puts the previous choice back and says so. The search is borderless over a hairline
  like the other pickers, matches with fuzzysort and ranks in one list; the
  list keeps its height while a search narrows it, so the field never moves
  under the typing. A popover placed above its trigger is held by its bottom
  edge (`ui/popover`), so a change of height never leaves it hanging.
- **The context ring** opens the numbers and "Summarize now".
- **Send** is a keycap fill until there is something to send, then Bark. It is
  36px on a touch tablet like the controls beside it (32px on a phone), so
  splitting into Steer and the delivery chevron mid-turn changes no height.
  While a run goes it is the ■ Stop; a first Escape shows "esc again to
  stop" beside it, and a second one stops.
- **The tray** above the text holds what waits on the composer: the side
  question, the Undo notice and the "↓ N new" chip. Queued messages (each
  with Remove) wait at the bottom of the transcript, under the running turn,
  faded. The transcript never shows the tray's items a second time.

## Bottom sheets

Bottom sheets (`ui/bottom-sheet.tsx`) are the phone form of any picker or
menu: a grab handle, drag or Esc to dismiss, safe-area padding, 44px rows.
As on iOS, a pull down anywhere on the content drags the sheet once nothing
under the finger is scrolled down; until then the pull scrolls back up.

## New-session hero

**New-session hero** (the draft screen): the workspace's name at the Title
step (`text-sm` semibold), a button that opens a filterable listbox of
workspaces (the only `shadow-depth` here), and "on" the computer in muted
text; then, on desktop, the full composer inline in a column up to 768px,
sitting a little above the optical middle. A folder list that fails to load
says so with Retry, and the picker still opens. Phones keep the composer docked at the bottom and never
collapse it. No starter prompts: the composer is the call to action. The
first message hands off to the chat in one motion: the composer box glides
to its docked slot (`slow`, a translate and a width tween, never a scale),
the hero fades out (`fast`) and the transcript fades in (`base`).

## Agent chips

**Agent chips** are `full`-radius pills using the identity triplet — soft
background, tuned text tone, solid dot.
