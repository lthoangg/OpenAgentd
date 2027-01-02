# Design: transcript and composer

Part of the design system. [`DESIGN.md`](../DESIGN.md) holds the tokens and the map of chapters.

## Transcript rows

**Transcript rows** (`ui/meta-row.tsx`): tool calls, reader steps and file
operations share one row: the content on the left, then right-aligned
tabular mono numbers (`0.1s`, `2.4s`, `exit 1`), so values line up down the
transcript. The numbers take only the width they need, and the target is cut
only when the row is full. 32px, 36px on touch, 44px on a phone. No icon gutter: the real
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
An opened row's body is one block on the keycap wash, as code in a reply is:
no frame, no strips, a line only between two sections.
A tool row has no tooltip: what its title cuts short (a long URL, query or
pattern) is the first line of the open row. Its menu (right-click, long
press) only opens files: **Open** `path` for each file a `patch` left in
place (no deleted file; a moved one at its new path) and the file a `read`
read, at the line it started from (`ToolCall/fileTargets.ts`), into the
canvas. Other tool rows open no app menu; Copy is the open row's.

## Reading a reply

**Reading a reply** (`utils/markdown.tsx`, `.oa-prose` in `index.css`): the
part of the app people look at most, so it is set as a page, not as UI.

- **Measure.** About 80 characters (`max-w-reading`); the message box has the
  same width.
- **Space comes before a block.** 12px between paragraphs, 20px around code,
  tables and quotes, 24px above a small heading, 32px above a section, 8px
  under a heading. List items sit 4px apart at every depth.
- **Headings** are 20, 17 and 15px under 15px prose, all semibold.
- **Code** in a line has the code font and no box; a short name never breaks.
  A block is one wash with no frame: Copy (and Run, for a shell block) shows
  over its corner on hover or focus, and on touch in a row above it, beside
  the language.
- **Tables** have a line under each row and a muted header, no grid and no
  fill. Copy shows over the corner on hover or focus, and on touch in a 28px
  row above, across from the word "Table". **Quotes** are muted and upright. **Checklists** have a tick or a ring.
- **What runs off the right edge fades** (`useClippedEnd`), and takes a tab
  stop so the arrow keys can reach it.
- **Thinking** is the same font, a step smaller and muted.
- **While it is written** (`utils/markdown-tail.ts`) bold and code look right
  from their first letter, and a table grows by whole rows.

## Approval

**Approval** (`Approval/ApprovalCard.tsx`): a call that waits for a yes. The
title names the exact tool once. Everything it would send is on the card, at
once: the command or the files, then each argument by name (the folder a
command runs in, an email's words, a patch's text). What is long folds after
six lines and ends in "…" with **Show all**; nothing else is ever left out
(`approval-content.ts`, and its test holds it). Why it asked, what the agent
says it is for and the rule **Always allow** adds sit in Details.

**Allow once** is the one dark button; no answer is red, since Deny loses
nothing. On a phone it takes the width, and the other three share a row.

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

**An error** is said once, in plain words: what failed, what to do, and the
button that does it ("The provider rejected this key", **Fix key**). The
service's own text, the code and the status wait under **Details**, where they
can be copied (`AgentView/plain-error.ts`). A failed call that is asked again
is one muted line ("The reply was cut off. Trying again in 5s."), with no
frame, model ID or code.

**Cards in the transcript** (a question, a plan review, a goal claim, a
waiting or stopped turn, the undo notice): one `border-subtle` frame, no
icon before the title, nothing framed inside. The decision sits on the card:
a question has only **Back** and **Next**, with **Send** in Next's place on
the last (or only) question, and keys 1–9 for its options. Until the
question has an answer that button says **Skip** and is not the dark one
(the caption says how many questions go out skipped). Its options are plain
rows; the chosen one takes the sidebar's selected fill and a tick. A plain question says
beside its caption how long is left ("Expires in about 2 minutes");
once it has expired, the card reads "Expired without a reply" and still
lists the question (what then happens is Settings → Sessions → Questions).
An answer typed but not sent moves to an empty message box; when the box
holds something, the card offers **Use my answer** instead. A
confirmation or a plan review shows no expiry. A plan review is the
exception: it is one unframed line, like a step, with the revision, the
outcome and **Open plan**, and the comments under it; while the review is
open it is one line (**Plan, revision N, sent for your review**, and **Open plan**
only while nothing else shows the plan), because the decision is elsewhere: only in
the Plan tab's footer, one row: how to comment, then the answers. Each
answer's hint names its key, ⌘↵ / ⌘⇧↵ (they answer only while the tab is on
screen, never from the chat box). The tab's toolbar says the revision and its
age, and a status only once the plan no longer waits. The chat box stays a chat
box; above it one line, **Needs you · plan rev N** · the plan's title ·
**Open plan**, steps aside while the tab is on screen. The answers
are **Approve** (or **Approve and keep going (N turns)** while a goal would
start, its turns behind its ⌄) and **Reply in chat**, which moves the comments to the chat
box as a chip, sent as a normal message with a **Plan comments** card. A waiting or
stopped turn says why and since when, lists its ways forward and has
**Copy details**. Content text in cards is at least 12px (`text-xs`);
`text-meta` is for chips and meta lines.

### The Plan tab on a phone

On a phone the Plan tab's answers are two full-width 44px buttons under the
thumb (`PlanPhoneAnswers`): the left one sends the comments from the plan
(**Send comment**, **Send N comments**) or, with none, is **Reply in chat**
(with comments, Reply in chat is in the plan's ⋯); the right one is a split
**Approve ⌄**. Its main part answers in one tap; its ⌄, a 44px target of its
own, opens a sheet with Approve, **Approve and keep going (N turns)** and
the turns. There is no hint line and no turns row: Approve says why it
waits in its own description. Approving plays the success haptic once the
server took it. The page's bar says **Canvas, revision N** and holds its ⋯,
so the tab has no toolbar row.

## Touch menus

**Touch menus.** A long press on a link or a `patch` / `read` row (Open the
file) opens the same items as right-click, as a bottom sheet with a
light haptic, the app's own sheet in the iOS and Android apps alike, and so
is a session row's menu. An agent's reply, your messages, code blocks and
other tool rows have no app menu, on desktop or touch: they keep the system
menu and native text selection, and their Copy / Edit buttons. A reply's
details sit behind its footer's meta line.

## Composer and run deck

**Composer and run deck** (`components/composer/`): the composer is docked at
the foot of the chat column on every screen, in the column's flow (never
floating over the transcript), up to the prose measure, always open:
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
[+•] [model · Level · Account ▾] (ring)          (mic)  [Send]
```

Every control in the deck is one height, the same steps as Send: 32px under
a mouse, 36px on touch. The run chip and the
ring sit by the "+" at every width, away from Send; only the microphone
is beside it. A phone keeps the
composer compact: its controls stay 36px (the deck's "+" skips the phone's
Button floor), Send is a 32px circle, and `touch-hit` grows their touch
area to 44px; the message
is 15px and the deck's labels 13px, the phone scale's Default steps. All
are rounded `rounded-control` (10px) but Send, a full
circle. The context ring has a full visible track and its percentage
beside it, on a phone and on desktop; its popover has the numbers, where it
summarizes, and "Summarize now". With a mouse, the
stacked chip (below) is 36px: its two lines need it.

### The add menu, paste and new lines

- **"+"** opens the add menu: Attach, Mention a file, Snippet, Commands and skills, Side question
  and, once the agent has one, Connectors (state in words, Sign in,
  on/off) under them on the sidebar wash. The deck has no connector
  button: while one needs the user, "+" carries a 6px dot in the orange
  text tone (its description names the connector) and opens at that
  section.
- **What goes with the message** (files, a long paste, comments on
  a page, a file or a plan) sits in the box above the text as 32px chips that
  wrap, each with its own ×; a picture shows itself at 24px. Files dragged
  over the window light up the box they would go to, nothing else. Why Send
  is off shows beside it once there is something to send.
- **A long paste** (40 or more lines, or 4,000 characters) becomes a
  "Pasted text · N lines" chip above the box, beside the files, showing
  its first line in mono, instead of filling the box. ⌘Z right after
  puts it in the box as text, and so does a paste inside an open code
  block. The chip opens a peek to read or edit it, with "Put in the box"
  (a popover on desktop, a bottom sheet on a phone). On send it follows
  the typed text as a `<pasted-text>` block (`lib/composer/pasted-text`), and the
  sent prompt shows it as a card under the bubble: closed to its size and
  first line, opened in place to a scrolling block with Copy.
- **New lines follow the text.** ⇧↵ (a phone's Return, which never sends)
  on a `- `, `* `, `1. ` or `- [ ] ` line starts the next item; on an empty
  item the marker goes and the list ends. Enter means the same everywhere,
  code blocks included: ↵ sends, ⇧↵ adds a line, and during a turn ⌘↵ /
  Ctrl+↵ stops it and sends (⌥↵ queues).

### The run chip and its menus

- **The run chip** names the model in sans (`claude-sonnet-4-6`), a label
  rather than an ID to copy, then the thinking level and a pinned account in
  words. The `provider:model` ID is in mono in its tooltip
  (`anthropic:claude-sonnet-4-6 · Change (⌘.)`, hidden while a menu is
  open), in its accessible name with the shortcut, and in the model menu. A long
  model name gives up its start (`…sonnet-4-6`), since models differ at the
  end, everywhere a model is named; a phone shows that end alone. Under 520px
  of composer width (container query) the chip stacks into two lines. On
  desktop and tablet each part (model, level, account) is its own target.
- **The run menus.** On desktop and tablet each part of the chip opens its
  own menu right above it, kept inside the window: the model (⌘.,
  `/model`), the thinking level (⌘⇧., `/think`) and the account
  (`/account`). The level menu shows only when the model has levels and the
  account menu only when the provider has a stored account; with one, it
  shows that account's limits and reset times in place of the note about
  moving on at a limit. The
  **model menu** is a search over the models grouped under their provider;
  the **thinking menu** lists the levels by their whole name (Auto first
  while the agent sets none, the agent's level marked default), a digit
  picking the row at that position (`⌘⇧. 3` sets High); the **account menu**
  lists the accounts with their quota and offers Reconnect for a signed-out
  one. ↑/↓ and Enter or a click pick and close; ←/→ and Tab move to the
  neighbouring menu as in a menu bar (from the search, Tab or → at the end
  of the text picks the highlighted model first), so `⌘. opus → 5` sets a
  model and its level. Every menu of the composer (these, **+**, `/` and `@`)
  is only its rows, 32px each, with no line of keys under them. No Reset or Make default: the agent's own model and
  level save no override. Every pick saves on the session; a refused save
  puts the previous choice back and says so. The search is borderless over a
  hairline like the other pickers, matches with fuzzysort and ranks in one
  list; the list keeps its height while a search narrows it, so the field
  never moves under the typing. A popover placed above its trigger is held by
  its bottom edge (`ui/popover`), so a change of height never leaves it
  hanging.

### The run sheet on phones

- **The run sheet** (phones) holds the same three menus as tabs, one list at
  a time at touch size, in one sheet "Model and thinking" that keeps its
  height on every tab. The tab bar sits at the foot of the sheet, in the
  thumb's reach (`ui/expanding-tabs`): the chosen tab is wider and reads its
  name over its value ("Thinking / High"); the others show their icon and
  value. With only the model there is no bar. The chip opens on Model,
  `/think` on Thinking and `/account` on Account. A tap on a row picks it and
  the sheet stays open, so model, thinking and account are set in one visit;
  a swipe down or a tap outside closes it. A sideways swipe on the list
  changes tab: the list follows the finger with its neighbour beside it, and
  the tab changes past 30% of the width or on a flick (design/motion.md →
  Expanding tabs). While the model search has the keyboard up, the bar steps
  aside.

### The ring, Send and the tray

- **The context ring** opens the numbers and "Summarize now".
- **Send** is a keycap fill until there is something to send, then Bark. It is
  36px on a touch tablet like the controls beside it (32px on a phone), so
  splitting into Steer and the delivery chevron mid-turn changes no height.
  While a run goes it is the ■ Stop; a first Escape shows "esc again to
  stop" beside it, and a second one stops.
- **The microphone** (`components/voice/`) turns speech into text on the
  device. A click or ⌘; starts and stops, a hold talks until the release.
  Until the model is loaded the button stays, with a ring turning around it,
  and a click cancels; what is said meanwhile is kept. While it listens it is
  one round control on the keycap wash, as high as Send and 300px wide: a
  filled square to stop, the last seconds of the voice as bars (a dot when it
  hears nothing), the time, then the language as its code, which switches with
  a click once a second one is added. On a phone the model and the context
  ring step aside for it, and the "+" becomes ×, which puts the draft back.
  Words land at the caret: the ones that may still change in the muted tone,
  settled ones in ink.
  Escape puts the draft back, ⌘Z right after takes the dictation back, and
  Send waits for the last words. The first use and every failure open a card
  at the button (a bottom sheet on a phone), never a toast.
- **The tray** above the text holds what waits on the composer: the side
  question, the Undo notice and the "↓ N new" chip. Queued messages wait at
  the bottom of the transcript, under the running turn, faded, with Edit
  (back into the box, after what is typed) and Remove; on a phone a tap
  edits. One held until the turn ends also offers "Send now" after its
  label, which steers it into the running turn. The transcript never shows
  the tray's items a second time.

## Bottom sheets

Bottom sheets (`ui/bottom-sheet.tsx`) are the phone form of any picker or
menu: a grab handle, drag or Esc to dismiss, safe-area padding, 44px rows.
As on iOS, a pull down anywhere on the content drags the sheet once nothing
under the finger is scrolled down; until then the pull scrolls back up.

## New-session hero

**New-session hero** (the draft screen): the workspace's name at the Title
step (`text-sm` semibold), a button that opens a filterable listbox of
workspaces (the only `shadow-depth` here), "on" the computer in muted
text; then, on desktop, the full composer inline in a column up to 768px,
sitting a little above the optical middle. A folder list that fails to load
says so with Retry, and the picker still opens. Phones keep the composer docked at the bottom and never
collapse it. No starter prompts: the composer is the call to action. On desktop a
muted `KeyHints` line under it names ⌘K, /, @ and ⌘/ for the first five
new sessions of a device (`NewSession/KeyHintsLine`); opening the palette
or the shortcuts sheet ends it, and touch screens never show it. The
first message hands off to the chat in one motion: the composer box glides
to its docked slot (`slow`, a translate and a width tween, never a scale),
the hero fades out (`fast`) and the transcript fades in (`base`).

## Agent chips

**Agent chips** are `full`-radius pills using the identity triplet — soft
background, tuned text tone, solid dot.
