/**
 * Design-system guard (DESIGN.md). Scans app source for class patterns that
 * drift from the tokens: sub-floor type, un-tokenized radius, ad hoc shadows,
 * raw black/white, hard-coded scrims, legacy arbitrary-var syntax, motion
 * written outside the `--motion-*` / `--ease-*` tokens, and so on.
 *
 * ``allow`` is an exact per-file count. Legitimate exceptions (rendered
 * content such as a PDF page or a web preview, the floating composer) stay
 * listed; everything else should be zero. The counts are exact, not maxima,
 * so fixing an offender means deleting its entry — the list only shrinks.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { SRC, sourceFiles } from './helpers/source-scan'

interface Rule {
  name: string
  why: string
  pattern: RegExp
  allow: Record<string, number>
}

/** A spacing or size utility with a px literal, under any variants (``phone:w-[51px]``, ``before:-inset-y-[7px]``). */
const PX_SIZE = /(?<![\w-])-?(?:p[xytblrse]?|m[xytblrse]?|gap(?:-[xy])?|space-[xy]|[hw]|size|min-[hw]|max-[hw]|inset(?:-[xy])?|top|bottom|left|right|start|end|translate-[xy]|basis|indent|scroll-[mp][xytblr]?)-\[-?\d+(?:\.\d+)?px\]/g

/** A padding, margin or gap off the six spaces (4, 8, 12, 16, 24, 32). ``0.5`` and ``px`` are optical nudges; a ``pl-5`` or more is room kept for an icon. */
const OFF_SPACE = /(?<![\w-])-?(?:(?:p[xytb]?|m[xytblr]?|gap(?:-[xy])?|space-[xy]|p[lr])-(?:1\.5|2\.\d+|3\.5|4\.5)|(?:p[xytb]?|m[xytb]?|gap(?:-[xy])?|space-[xy])-(?:5|7|9|1[0-4])(?:\.\d+)?)(?![\w.])/g

const RULES: Rule[] = [
  {
    name: 'px-text',
    why: 'type is rem so it follows Text size and Dynamic Type; use text-meta, text-xs, text-code, text-sm…',
    pattern: /(?<![\w-])text-\[\d+(?:\.\d+)?px\]/g,
    allow: {},
  },
  {
    name: 'bare-rounded',
    why: 'bare `rounded` is Tailwind\'s un-themed radius; use rounded-xs, rounded-md or a Stage token',
    pattern: /(?<![\w:-])rounded(?![\w-])/g,
    allow: {},
  },
  {
    name: 'pure-white-black',
    why: 'every neutral is warm; raw white/black only where real content renders',
    pattern: /(?<![\w-])(?:bg|text|border|ring)-(?:white|black)(?![\w/-])/g,
    allow: {
      // Rendered content: image/video letterbox, PDF page, web preview.
      'components/media/MarkdownMedia.tsx': 1,
      'components/PdfDocumentViewer.tsx': 1,
      'components/FileViewerPanel.tsx': 1,
      'components/Preview/PreviewTabView.tsx': 2,
      // QR code: scanners need a white quiet zone in both themes.
      'components/ConnectQrCode.tsx': 1,
    },
  },
  {
    name: 'black-scrim',
    why: 'modal and drawer scrims use bg-(--color-overlay)',
    pattern: /(?<![\w-])bg-black\/\d+/g,
    allow: {
      // Media lightbox: content wants a near-black stage.
      'components/FileLightbox.tsx': 1,
    },
  },
  {
    name: 'adhoc-shadow',
    why: 'depth is tonal; floating layers use shadow-(--shadow-depth)',
    pattern: /(?<![\w-])shadow(?:-(?:2xs|xs|sm|md|lg|xl|2xl)|-\[[^\]]*\])?(?![\w-])/g,
    allow: {
      // Rendered content: PDF page and sized web-preview viewport.
      'components/PdfDocumentViewer.tsx': 1,
      'components/Preview/PreviewTabView.tsx': 1,
    },
  },
  {
    name: 'adhoc-hover-wash',
    why: 'a quiet control hovers to --color-fill-hover, a control on the keycap wash to --color-fill-key-hover; eight different bg-key alphas made the same hover eight shades',
    pattern: /(?<![\w-])(?:[\w-]+:)*hover:bg-\(--bg-key\)(?:\/\d+)?/g,
    allow: {},
  },
  {
    name: 'partial-keycap-wash',
    why: 'the keycap wash has one strength; five alphas (/20 to /80) made the same strip five shades. Keyboard focus fills like hover (--color-fill-hover), a press takes the full wash',
    pattern: /(?<![\w-])(?:[\w-]+:)*bg-\(--bg-key\)\/\d+/g,
    allow: {},
  },
  {
    name: 'side-bar',
    why: 'a state or a quote is carried by words, colour and fills, never a coloured or grey bar down one side (rulebook → Fewer borders)',
    pattern: /(?<![\w-])(?:[\w-]+:)*border-[lr]-(?:2|4|\[\d+px\])(?![\w-])/g,
    allow: {
      // The camera viewfinder's corner brackets.
      'components/phone/QrScanOverlay.tsx': 4,
    },
  },
  {
    name: 'strong-container-frame',
    why: 'a card, notice or attachment on the card fill or the wash has one border-subtle hairline; the stronger --color-border is for text fields (rulebook → Fewer borders)',
    pattern: /(?<![\w-])border border-\(--color-border\) (?:[\w-]+ )*?bg-\(--bg-(?:card|key)\)/g,
    allow: {},
  },
  {
    name: 'px-radius',
    why: 'corners come from the radius tokens (rounded-control, -surface, -menu, -panel, xs/md), never rounded-[7px]',
    pattern: /(?<![\w-])rounded(?:-[trblse]{1,2})?-\[\d+(?:\.\d+)?px\]/g,
    allow: {
      // A 6px category swatch: square with the corner just softened.
      'components/Telemetry/categories.tsx': 1,
    },
  },
  {
    name: 'third-weight',
    why: 'two weights per view: 600 for titles, 400 for everything else, label and hint told apart by colour (redesign → Stage type)',
    pattern: /(?<![\w-])(?:[\w-]+:)*font-(?:medium|bold)(?![\w-])/g,
    allow: {},
  },
  {
    name: 'animated-layout-motion',
    why: 'framer-motion animating height or width re-lays-out every frame; a fold uses ui/collapsible (grid rows)',
    pattern: /(?:initial|animate|exit)=\{\{[^}]*\b(?:height|width)\s*:/g,
    allow: {},
  },
  {
    name: 'legacy-var-syntax',
    why: 'use the Tailwind v4 shorthand `(--token)` instead of `[var(--token)]`',
    pattern: /\[var\(--/g,
    allow: {},
  },
  {
    name: 'invalid-fraction',
    why: 'spacing only accepts quarter steps; anything else generates no CSS',
    pattern: /(?<![\w-])-?(?:p[xytblr]?|m[xytblr]?|gap(?:-[xy])?|[hw]|min-[hw]|max-[hw]|size|top|left|right|bottom|inset(?:-[xy])?|space-[xy])-\d+\.[1-46-9](?![\w.])/g,
    allow: {},
  },
  {
    name: 'px-size',
    why: 'a spacing or size is a quarter step of the scale (w-30, -top-1, pr-4.75) or a named --spacing-* token in index.css for geometry the OS fixes in points (the phone switch, the alert), never w-[120px]',
    pattern: PX_SIZE,
    allow: {},
  },
  {
    name: 'off-space',
    why: 'padding, margins and gaps come from six steps: 1, 2, 3, 4, 6, 8 (4 to 32px), so like things line up (layout → Spacing rhythm)',
    pattern: OFF_SPACE,
    allow: {
      // Room kept for the arrows beside a picture, and for a sheet's two bar buttons.
      'components/FileLightbox.tsx': 1,
      'components/ui/bottom-sheet.tsx': 1,
      // The phone's model, thinking and account picker keeps its feel, spacing included.
      'components/composer/RunPicker.tsx': 3,
      'components/ui/expanding-tabs.tsx': 2,
    },
  },
  {
    name: 'accent-focus-ring',
    why: 'Signal Blue (--focus-ring) is the only interaction colour',
    pattern: /focus(?:-within|-visible)?:ring-\(--color-accent\)/g,
    allow: {},
  },
  {
    name: 'focus-ring-class',
    why: 'keyboard focus is the one 2px outline index.css draws on every control; a focus-visible ring on top drew a second ring in a second blue',
    pattern: /(?<![\w-])focus-visible:ring-(?!inset(?![\w-]))[\w-]*(?:\([^)]*\))?(?:\/\d+)?/g,
    allow: {},
  },
  {
    name: 'accent-selection-fill',
    why: 'a chosen segment, tab or option fills with --color-fill-selected (a raised tone on dark), not the near-white accent, which outshines the content in dark mode',
    pattern: /(?:[\w-]+:)?bg-\(--color-accent\)\s+(?:[\w-]+:)?text-\(--color-text-on-accent\)/g,
    allow: {
      // Send and Stop are the action, not a selection.
      'components/InputComposer/sendButton.tsx': 1,
    },
  },
  {
    name: 'border-tone-hover',
    why: 'a control on the keycap wash hovers to --color-fill-key-hover, half way to a chosen fill; a border tone is as dark as the chosen sand on paper, so a hovered option looked picked',
    pattern: /(?<![\w-])(?:[\w-]+:)*hover:bg-\(--color-border(?:-subtle|-strong)?\)/g,
    allow: {},
  },
  {
    name: 'faint-focus-ring',
    why: 'keyboard focus is a solid 2px ring or outline in --focus-ring; a 40% one is hard to see',
    pattern: /focus-visible:(?:ring|outline)-\(--focus-ring\)\/\d+/g,
    allow: {},
  },
  {
    name: 'dead-focus-outline',
    why: 'the keyboard outline is unlayered CSS (index.css), so focus-visible:outline-none or an outline colour class does nothing; a control that shows focus another way sets data-focus-ring="off"',
    pattern: /(?<![\w-])focus-visible:outline-(?:none|2|\(--color-accent\))(?![\w-])/g,
    allow: {},
  },
  {
    name: 'focus-colour-class',
    why: 'the global focus rule (index.css) sets the outline colour on every control and overrides a component’s; a colour class on top only suggests a second blue',
    pattern: /(?<![\w-])focus-visible:outline-\(--focus-(?:ring|outline)\)/g,
    allow: {},
  },
  {
    name: 'off-scale-text',
    why: 'type has one scale: text-meta, -subhead, -xs, -code, -sm, -title, text-page-title for a Settings page heading and text-stat for the one display number; Tailwind’s base, lg, xl and larger steps are unset and build nothing',
    pattern: /(?<![\w-])(?:[\w-]+:)*text-(?:base|lg|xl|[2-9]xl|reading)(?![\w-])/g,
    allow: {},
  },
  {
    name: 'off-scale-radius',
    why: 'corners come from the Stage shape (rounded-panel, -menu, -surface, -control); the 6px sm and the 2xl to 4xl radii are unset and build nothing',
    pattern: /(?<![\w-])(?:[\w-]+:)*rounded(?:-[tblrse]{1,2})?-(?:sm|2xl|3xl|4xl)(?![\w-])/g,
    allow: {},
  },
  {
    name: 'blue-field-focus',
    why: 'a clicked text field shows focus with a stronger edge (the muted text tone); a blue glow on every click is not native (the ring is for keyboard focus)',
    pattern: /(?:focus|focus-within|focus-visible):border-\(--focus-ring\)|(?:focus|focus-within):ring-(?:[1-9]|\(--focus-ring\))|(?<![\w:-])ring-\(--focus-ring\)\/\d+/g,
    allow: {},
  },
  {
    name: 'pulsing-text',
    why: 'pulse only a live dot, a mark or a skeleton; pulsing words are hard to read (state goes in a chip or a static "…")',
    pattern: /(?<![\w-])(?:animate-pulse|oa-breathe)(?![\w-])/g,
    allow: {
      // Skeleton blocks.
      'components/ui/skeleton.tsx': 1,
      // Live dots and marks, not text.
      'components/AgentChatView/FileDropOverlay.tsx': 1,
      'components/ui/status-dot.tsx': 1,
      // The download icon while a file downloads.
    },
  },
  {
    name: 'bracket-z-index',
    why: 'write numeric z-index as z-60, not z-[60]',
    pattern: /(?<![\w-])z-\[\d+\]/g,
    allow: {},
  },
  {
    name: 'z-index-off-scale',
    why: 'layers are 0-2, 10, 20, 30, 40, 50, 60, 70, 80 and 9999 (DESIGN.md → Stacking); a value between two of them is named there and listed here',
    pattern: /(?<![\w-])-?z-(?!(?:[012]|[1-8]0|9999)(?![\w-]))\d+(?![\w-])/g,
    allow: {
      // 11: the pinned fold header, over in-block controls (10), under a panel's chrome (20).
      'hooks/transcript-scroll/useStickyFold.ts': 1,
      // 25: the desktop drawer's backdrop, over a panel's chrome (20), under the drawer (30).
      // (Two: the class, and the second line of the JSX comment that explains it.)
      'components/Sidebar.tsx': 2,
    },
  },
  {
    name: 'hover-only',
    why: 'nothing appears only on hover: show an action at rest (muted) or put it in the More / right-click / long-press menu',
    pattern: /^(?=.*(?<![\w:/-])(?:md:)?opacity-0(?![\w-]))(?=.*group-hover(?:\/[\w-]+)?:opacity-100).*$/g,
    allow: {
      // The table copy button: shown on focus and always on touch, and
      // text in a table can still be selected and copied by hand.
      'utils/markdown.tsx': 1,
      // A code block's Copy and Run: the same, and its right-click menu copies too.
      'components/CodeBlock.tsx': 1,
    },
  },
  // ── Contrast with the existing palette (DESIGN.md → Colors) ─────────────
  {
    name: 'dimmed-text',
    why: 'a text tone at partial alpha drops under AA (muted at 60% is 2.5:1); use text-muted instead',
    pattern: /(?<![\w-])(?:[\w-]+:)*(?:text|placeholder)-\(--color-text(?:-[\w-]+)?\)\/\d+/g,
    allow: {},
  },
  {
    name: 'opacity-on-text',
    why: 'fading words with opacity drops them under AA; use a lower text tone. Disabled controls, decorative icons and drag ghosts are the exceptions',
    pattern: /^(?=.*(?<![\w:-])text-\(--color-text(?:-[\w-]+)?\)).*(?<![\w:/-])opacity-(?:[1-9]\d?)(?![\w-])/g,
    allow: {
      // Disabled controls (WCAG exempts them).
      'components/ui/calendar.tsx': 1,
      // A queued message, held back at 75% (ink stays above 7:1).
      'components/PendingMessageQueue.tsx': 1,
    },
  },
  {
    name: 'solid-hue-text',
    why: 'solid state hues are ~2:1 on paper; text and icons use the -text tones (accent-orange-text, accent-green-text, accent-blue-text)',
    pattern: /(?<![\w-])text-\(--(?:color-(?:warning|success|info)|accent-(?:blue|green|orange))\)/g,
    allow: {},
  },
  {
    name: 'solid-hue-dot',
    why: 'status dots, bars and marks use the -text tones, which reach 3:1 on paper; the solid hues stay for checked controls',
    pattern: /(?<![\w:-])bg-\(--(?:color-(?:warning|success|info)|accent-(?:blue|green|orange))\)(?![\w/-])/g,
    allow: {},
  },
  {
    name: 'stray-blue',
    why: 'Signal Blue is the logo and keyboard focus only (--logo-signal, --focus-ring); states, links, file names, washes and checked controls use ink, the warm accent or a state hue',
    pattern: /--accent-blue(?:-soft|-text)?(?![\w-])|#(?:5865F2|1877F2)(?![\w])/gi,
    allow: {},
  },
  {
    name: 'focus-colour-off-focus',
    why: 'the focus colour marks keyboard focus only: hover, drag, drop and open states use the warm ramp (border-strong, text-muted)',
    pattern: /(?<![^\s'"`])(?![^\s'"`]*focus[^\s'"`]*:)[^\s'"`]*(?:bg|border|text)-\(--focus-ring\)/g,
    allow: {},
  },
  // ── Motion (DESIGN.md → Motion) ──────────────────────────────────────────
  {
    name: 'transition-all',
    why: 'name the properties that change (transition-colors, -opacity, -transform); `all` also animates layout and focus rings',
    pattern: /(?<![\w-])transition-all(?![\w-])/g,
    allow: {},
  },
  {
    name: 'raw-duration-class',
    why: 'durations come from the tokens: duration-(--motion-instant|fast|base|slow|glacial)',
    pattern: /(?<![\w-])duration-(?:\d+|\[[^\]]*\])(?![\w-])/g,
    allow: {},
  },
  {
    name: 'animate-with-transition-duration',
    // A line that names a transition (transition-colors, …) may also time it.
    why: 'time tw-animate-css with animation-duration-(--motion-*); duration-* also sets transition-duration, which with no transition-* class animates every property (a tooltip slides in from 0,0)',
    pattern: /^(?!.*(?<![\w:-])transition(?![\w]))(?=.*(?<![\w-])animate-(?:in|out)(?![\w-])).*(?<![\w-])duration-\(/g,
    allow: {},
  },
  {
    name: 'raw-ease-class',
    why: 'Tailwind\'s ease-in/out curves are not ours; write ease-(--ease-out) or ease-(--ease-in-out)',
    pattern: /(?<![\w(-])ease-(?:in|out|in-out|linear)(?![\w)-])/g,
    allow: {},
  },
  {
    name: 'raw-seconds-duration',
    why: 'framer-motion durations come from DURATIONS_S in lib/motion.ts',
    pattern: /\bduration:\s*0?\.\d+/g,
    allow: {},
  },
  {
    name: 'raw-cubic-bezier',
    why: 'curves come from EASINGS in lib/motion.ts or var(--ease-*)',
    pattern: /cubic-bezier\(\s*[\d.]/g,
    allow: {},
  },
  {
    name: 'raw-unmount-delay',
    why: 'an exit timer must equal its animation, so pass a token (DURATIONS_S.fast * 1000), not a number',
    pattern: /useDeferredUnmount\([^)]*,\s*\d+\s*\)/g,
    allow: {},
  },
  {
    name: 'layout-transition',
    why: 'animating width/height/inset/margin/padding re-lays-out every frame; move with translate or scale, reveal with grid rows (ui/collapsible)',
    pattern: /transition-\[[^\]]*\b(?:width|height|left|right|top|bottom|inset|margin|padding)\b/g,
    allow: {
      // The current page dot widens into a pill among its few siblings.
      'components/FileLightbox.tsx': 1,
      // The switch thumb stretches while pressed (16px → 22px) inside a fixed track.
      'components/ui/switch.tsx': 1,
    },
  },
  {
    name: 'overshoot-on-screen',
    why: 'screens, sheets and pushes move on --ease-sheet or the critically damped spring (no overshoot); the overshooting springs are for small controls only (DESIGN.md → Phone system)',
    pattern: /ease-spring-(?:soft|snappy)|EASINGS\.spring(?:Soft|Snappy)/g,
    allow: {
      // Small controls: a switch thumb, a swapped icon, a dropped tab.
      'components/ui/switch.tsx': 1,
      'components/ui/swap.tsx': 1,
      'components/WorkspacePanel/useTabDrag.ts': 1,
      // The segmented thumb settles a pick with a small spring (ui/segment-thumb).
      'components/ui/segment-thumb.tsx': 1,
      // The expanding tabs' contents slide and their icon pops inside the bar (ui/expanding-tabs).
      'components/ui/expanding-tabs.tsx': 2,
    },
  },
  {
    name: 'faded-words',
    why: 'never fade words with opacity: a secondary line uses the muted text token (it keeps AA contrast)',
    // A text span whose class fades it: `<span className="block opacity-70">Open Changes</span>`.
    pattern: /<span className="[^"]*(?<![\w:-])opacity-\d+[^"]*">(?=[^<\s])/g,
    allow: {},
  },
  {
    name: 'italic-text',
    why: 'italics mark one thing, the preview tab that the next file replaces (rulebook → Editor Tabs); a note or a pending state reads in the muted colour or with a mark',
    pattern: /(?<![\w-])(?:[\w-]+:)*italic(?![\w-])/g,
    allow: {
      // The preview tab, on the strip and in its overflow list.
      'components/WorkspacePanel/DockTabBar.tsx': 2,
    },
  },
  {
    name: 'upper-case-label',
    why: 'upper case appears in one place, the captions inside an opened step (redesign → Stage type); every other label is sentence case at the meta step',
    pattern: /(?<![\w-])(?:[\w-]+:)*(?:label-caps|uppercase)(?![\w-])/g,
    allow: {
      // The captions inside an opened tool step.
      'components/ToolCall/SectionHeader.tsx': 1,
    },
  },
  {
    name: 'hand-copy',
    why: 'Copy is one control, ui/copy-button (a ✓ that swaps in, "Copied" read aloud, a toast when the clipboard refuses); six hand-made ones each did part of that',
    pattern: /<Copy\b/g,
    allow: {
      'components/ui/copy-button.tsx': 1,
      // Copies a file it must fetch first, so it has a busy state.
      'components/FileViewerPanel.tsx': 1,
      // The prompt's turn action, beside Edit, in the turn-action row's own control.
      'components/AgentView/UserBubble.tsx': 1,
    },
  },
  {
    name: 'backdrop-blur',
    why: 'scrims are --color-overlay with no blur and popovers do not blur what is under them (foundations → Elevation); a control over a scrim sits on ScrimTile',
    pattern: /(?<![\w-])(?:[\w-]+:)*backdrop-blur(?:-\w+)?(?![\w-])/g,
    allow: {},
  },
  {
    name: 'hand-kbd',
    why: 'a key on screen is Kbd (a keycap), MenuShortcut (the end of a menu row) or KeyHints (a hint row), from ui/kbd; hand-made ones drew four keycap looks, one with a border',
    pattern: /<kbd\b/g,
    allow: {
      // The primitives: Kbd and MenuShortcut.
      'components/ui/kbd.tsx': 2,
      // An option's number key, on KBD_CLASS, toned with the option's own fill.
      'components/AskUser/QuestionCard.tsx': 1,
    },
  },
  {
    name: 'curly-quote',
    why: 'UI text uses straight quotes and apostrophes (DESIGN.md → Rulebook 11), as the OS types them; curly ones in one string and straight in the next read as two voices',
    pattern: /[‘’“”]/g,
    allow: {},
  },
  {
    name: 'three-dot-ellipsis',
    why: 'UI text uses the ellipsis character "…", not three dots',
    // A string that reads as words and ends in "...": 'Loading release notes...'.
    pattern: /['"`][A-Z][^'"`\n]*[a-z]\.\.\.['"`]/g,
    allow: {},
  },
  {
    name: 'icon-off-scale',
    why: 'arrows, checks, spinners and icons beside 12px text are 12px, every other icon 16 (20 in phone bars and EmptyState) (DESIGN.md → Rulebook 4)',
    pattern: /(?<![\w-])size=\{(?:9|10|11|13|14|15|17|18|19|21|22|23|24)\}/g,
    allow: {
      // The menu-bar popup and the island are their own small windows.
      'tray/TrayPopup.tsx': 1,
      'island/Island.tsx': 8,
    },
  },
  {
    name: 'icon-shrink',
    why: 'an icon keeps its size on desktop; a 10px glyph is under the scale',
    pattern: /(?<![\w:-])md:h-2\.5 md:w-2\.5(?![\w-])/g,
    allow: {},
  },
  {
    name: 'icon-stroke',
    why: 'icons share one line weight, set once in index.css (DESIGN.md → Rulebook 4); a stroke of its own reads as another icon set',
    pattern: /(?<![\w-])strokeWidth=\{/g,
    allow: {
      // The menu-bar popup and the island are their own small windows,
      // drawn to the menu bar's weights.
      'tray/TrayPopup.tsx': 4,
      'tray/ProviderList.tsx': 1,
      'tray/ServerPicker.tsx': 3,
      'island/Island.tsx': 4,
    },
  },
  {
    name: 'x-glyph-size',
    why: 'a close × is CloseButton\'s 16px glyph; a remove × inside a chip is 12px (DESIGN.md → Rulebook 6)',
    pattern: /<X\b[^>]*\bsize=\{(?!1[26]\})\d+\}/g,
    allow: { 'island/Island.tsx': 2 },
  },
  {
    name: 'dialog-footer-flex',
    why: 'DialogFooter lays out its buttons (stacked on a phone, in the OS order on desktop); overriding its flex breaks both (DESIGN.md → Rulebook 7)',
    pattern: /<DialogFooter\b[^>]*className="[^"]*(?<![\w:-])(?:flex|flex-row)(?![\w-])/g,
    allow: {},
  },
  {
    name: 'day-first-date',
    why: 'dates read "Oct 29" / "Today 14:32" from utils/format.ts, never dd/MM (DESIGN.md → Dates)',
    pattern: /['"`]dd\/MM/g,
    allow: {},
  },
  {
    name: 'system-locale-date',
    why: 'dates and times read in English whatever the system locale, from utils/format.ts (DESIGN.md → Dates); toLocaleTimeString gave "2:05 PM" on one Mac and "14.05" on the next',
    pattern: /\.toLocale(?:Date|Time)String\(|new Intl\.DateTimeFormat\((?:undefined|\[\]|\))/g,
    allow: {
      // A data attribute for the day grid, not text.
      'components/ui/calendar.tsx': 1,
    },
  },
  // ── Desktop system (DESIGN.md → Desktop system) ──────────────────────────
  {
    name: 'mac-glyph-in-copy',
    why: 'keys are spelled for the platform (shortcutLabel, chord labels), so Windows and Linux read Ctrl+K; a literal ⌘ belongs only in the helpers that switch on the OS',
    pattern: /⌘/g,
    allow: {
      // The shortcut formatters: each returns ⌘ only on a Mac. Every other
      // label is built with them, never typed by hand.
      'lib/keyboard-shortcut.ts': 1,
      'lib/keyboard/chord.ts': 1,
      'tray/shortcuts.ts': 1,
      // The second line of a JSX comment (the comment filter sees only the first).
      'components/AgentChatView/AgentChatHeader.tsx': 1,
    },
  },
  {
    name: 'spelled-key-in-copy',
    why: 'a key named after a control ("Earlier (Shift+←)") is spelled for the platform with formatChord or shortcutLabel, so a Mac reads ⇧← (DESIGN.md → Shortcuts in menus and tooltips)',
    pattern: /\((?:Shift|Ctrl|Alt|Cmd|Option)\+[^)]*\)/g,
    allow: {},
  },
]

/** Comment lines describe classes without applying them. */
const COMMENT_LINE = /^(?:\*|\/\/|\/\*|\{\/\*)/

function countMatches(pattern: RegExp): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const file of sourceFiles(SRC)) {
    let count = 0
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (COMMENT_LINE.test(line.trim())) continue
      count += line.match(pattern)?.length ?? 0
    }
    if (count) counts[relative(SRC, file)] = count
  }
  return counts
}

describe('design lint', () => {
  for (const rule of RULES) {
    it(`${rule.name}: ${rule.why}`, () => {
      expect(countMatches(rule.pattern)).toEqual(rule.allow)
    })
  }

  // The px-size rule must keep catching what it names, or an empty count proves nothing.
  it('px-size catches px sizes under variants and leaves the scale and named tokens alone', () => {
    const hits = (text: string) => text.match(PX_SIZE)?.length ?? 0
    expect(hits('w-[120px] phone:h-[31px] before:-inset-y-[7px] bottom-[-4px] max-w-[640px] pr-[19px]')).toBe(6)
    expect(hits('w-30 phone:h-switch-phone-h -inset-y-2.75 max-w-160 max-w-[calc(100%-2rem)] text-[13px] border-[1.5px]')).toBe(0)
  })

  it('off-space catches values between the steps, and leaves the steps, nudges and icon room alone', () => {
    const hits = (text: string) => text.match(OFF_SPACE)?.length ?? 0
    expect(hits('px-2.5 md:gap-1.5 -mt-3.5 space-y-5 py-10 pr-1.5 hover:p-7')).toBe(7)
    expect(hits('px-3 md:gap-2 mt-0.5 space-y-px pl-5 pr-14 py-8 w-2.5 top-1.5 gap-16 -mx-4 px-6')).toBe(0)
  })

  it('z-index-off-scale catches a number off the scale, under a variant too, and leaves the layers alone', () => {
    const pattern = RULES.find((rule) => rule.name === 'z-index-off-scale')?.pattern ?? /$^/g
    const hits = (text: string) => text.match(pattern)?.length ?? 0
    expect(hits('z-45 md:z-15 -z-5 z-100 z-11 z-9998')).toBe(6)
    expect(hits('z-0 z-2 z-10 md:z-20 z-80 z-9999 xyz-45 translate-z-3 z-[60] z-(--layer)')).toBe(0)
  })

  // A bare ``transition-colors`` (a hover) takes Tailwind's default timing,
  // so the theme pins it to the hover step instead of Tailwind's 150ms:
  // every button changes colour at ``instant`` without naming a duration.
  it('bare-transition-timing: a transition with no duration runs at instant on ease-in-out', () => {
    const css = readFileSync(join(SRC, 'index.css'), 'utf8')
    expect(css).toMatch(/--default-transition-duration:\s*var\(--motion-instant\);/)
    expect(css).toMatch(/--default-transition-timing-function:\s*var\(--ease-in-out\);/)
  })

  // 7.1 impeccable: a tool row in the transcript came in on an overshooting
  // spring. The CSS keyframes keep to the same rule as the source.
  it('overshoot-on-screen in the CSS: only small controls animate on a spring', () => {
    const css = readFileSync(join(SRC, 'index.css'), 'utf8')
    const springy = [...css.matchAll(/animation:\s*([\w-]+)[^;]*var\(--ease-spring-(?:soft|snappy)\)/g)].map(([, name]) => name)
    // A swapped icon, and the card that follows a dragged file.
    expect(springy).toEqual(['drag-card-enter', 'oa-icon-in'])
  })

  // Rulebook 5: header, overlay and find-bar chrome draws its icon actions
  // with Button / CloseButton, never a hand-rolled <button>.
  it('primitive-chrome: headers, overlay headers and find bars use Button and CloseButton only', () => {
    const chrome = [
      'components/AgentChatView/AgentChatHeader.tsx',
      'components/ui/app-overlay.tsx',
      'components/TranscriptFind.tsx',
      'components/Terminal/TerminalFindBar.tsx',
      'components/SchedulerPanel/TaskDetailView.tsx',
    ]
    const handRolled = chrome.filter((file) => /<button\b/.test(readFileSync(join(SRC, file), 'utf8')))
    expect(handRolled).toEqual([])
  })

  // An action that cannot be undone asks through ConfirmDialog: Cancel takes
  // focus, the confirm is busy after one press, a phone gets the alert. Eleven
  // hand-built copies each got a different part of that wrong.
  it('hand-built-confirm: no dialog outside ui/ ends in its own danger button', () => {
    const handBuilt = sourceFiles(join(SRC, 'components'))
      .concat(sourceFiles(join(SRC, 'routes')))
      .filter((path) => !path.includes('/components/ui/'))
      .filter((path) => {
        const text = readFileSync(path, 'utf8')
        return /<DialogFooter\b[\s\S]*?variant=["']danger["'][\s\S]*?<\/DialogFooter>/.test(text)
      })
      .map((path) => relative(SRC, path))
    expect(handBuilt).toEqual([])
  })

  // A class or var() naming a custom property that no stylesheet or style
  // object defines resolves to nothing: a card lost its corners
  // (--radius-card), plugin dots their fill (--color-success-text), a frame
  // turned to the text colour (--border-subtle).
  it('undefined-css-var: every --token a class or var() reads is defined somewhere', () => {
    expect(undefinedVars()).toEqual({
      // The website's logo stylesheet, kept here as its source; the site defines --signal.
      'lib/brand/logo.css': ['--signal'],
    })
  })

  it('undefined-css-var finds a missing token in a class and in var(), and leaves fallbacks and templates alone', () => {
    const defined = new Set(['--ok'])
    expect(missingVars('rounded-(--radius-card) bg-(--ok) border-(--nope)/40', defined)).toEqual(['--radius-card', '--nope'])
    expect(missingVars('fill: var(--gone); left: var(--tail-x, 20px); var(--motion-${step})', defined)).toEqual(['--gone'])
  })

  // Text that does a job (labels, hints, keys, errors) is never under 11px,
  // at any text size: arbitrary sizes in classes, and every size in the CSS.
  describe('text-floor: no text under 11px', () => {
    it('finds a 10px label however it is written', () => {
      expect(subFloorSizes('className="text-[0.625rem] uppercase"')).toEqual(['0.625rem'])
      expect(subFloorSizes('text-[10px]')).toEqual(['10px'])
      expect(subFloorSizes('  --oa-phone-meta: 0.625rem;')).toEqual(['0.625rem'])
      expect(subFloorSizes('  --oa-text-meta: 0.625rem;')).toEqual(['0.625rem'])
      expect(subFloorSizes('.kbd { font-size: 10px; }')).toEqual(['10px'])
      expect(subFloorSizes('text-meta text-[0.6875rem] text-[0.85em] --oa-phone-meta: 0.6875rem; --oa-text-meta: 0.6875rem;')).toEqual([])
    })

    it('the source and the CSS hold the floor', () => {
      const offenders: Record<string, string[]> = {}
      const files = [...sourceFiles(SRC), ...['index.css', 'styles/tokens.css'].map((name) => join(SRC, name))]
      for (const file of files) {
        const sizes = readFileSync(file, 'utf8').split('\n')
          .filter((line) => !COMMENT_LINE.test(line.trim()))
          .flatMap(subFloorSizes)
        if (sizes.length) offenders[relative(SRC, file)] = sizes
      }
      // The connector monogram is a mark drawn in letters (aria-hidden), not text that does a job.
      expect(offenders).toEqual({ 'components/ConnectorIcon.tsx': ['0.5625rem', '0.625rem'] })
    })
  })

  // The third-weight rule above, for the stylesheets: the app, the tray and
  // the island set text in 400 or 600 only.
  it('third-weight in the CSS: no stylesheet sets weight 500', () => {
    const sheets = ['index.css', 'tray/tray.css', 'island/island.css', 'highlights.css']
    const medium = sheets.filter((sheet) => /font-weight:\s*500\b/.test(readFileSync(join(SRC, sheet), 'utf8')))
    expect(medium).toEqual([])
  })
})

/** Sizes under 11px (0.6875rem) written as a text class, a font size or a text-size variable. */
function subFloorSizes(line: string): string[] {
  const SIZE = /(?:(?<![\w-])text-\[|font-size:\s*|--(?:text-[\w-]+|oa-text-[\w-]+|oa-phone-(?:meta|subhead|body)):\s*(?:calc\()?)(\d*\.?\d+)(rem|px)/g
  return [...line.matchAll(SIZE)]
    .filter(([, value, unit]) => Number(value) * (unit === 'rem' ? 16 : 1) < 11)
    .map(([, value, unit]) => `${value}${unit}`)
}

/** Custom properties a stylesheet declares (`--x:`) or code sets (`'--x':`, `['--x' as string]`, `setProperty('--x'`). */
function definedVars(texts: string[]): Set<string> {
  const defined = new Set<string>()
  for (const text of texts) {
    for (const [, name] of text.matchAll(/(--[\w-]+)\s*:/g)) defined.add(name)
    for (const [, name] of text.matchAll(/['"`](--[\w-]+)['"`]\s*(?:as\s+\w+\s*)?[:,\]]/g)) defined.add(name)
    for (const [, name] of text.matchAll(/setProperty\(\s*['"`](--[\w-]+)/g)) defined.add(name)
  }
  return defined
}

/** Tokens read by a class (`bg-(--x)`) or a `var(--x)` with no fallback that `defined` lacks; a name built in a template (`--motion-${…}`) is skipped. */
function missingVars(text: string, defined: Set<string>): string[] {
  const missing: string[] = []
  const lines = text.split('\n').filter((line) => !COMMENT_LINE.test(line.trim()))
  for (const [, name, after] of lines.join('\n').matchAll(/(?:-\(|var\()(--[\w-]*[\w])(\s*,|\$\{|-\$\{|-\*)?/g)) {
    if (after || defined.has(name) || missing.includes(name)) continue
    missing.push(name)
  }
  return missing
}

function undefinedVars(): Record<string, string[]> {
  const files = sourceFiles(SRC, /\.(ts|tsx|css)$/)
  const texts = files.map((file) => readFileSync(file, 'utf8'))
  const defined = definedVars(texts)
  const out: Record<string, string[]> = {}
  files.forEach((file, index) => {
    const missing = missingVars(texts[index], defined)
    if (missing.length) out[relative(SRC, file)] = missing
  })
  return out
}
