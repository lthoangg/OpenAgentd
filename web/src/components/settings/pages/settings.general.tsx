/**
 * The pages under Settings → General's heading that every device has:
 * Appearance (color theme and text size) and Chat (how much detail, Simple
 * or Full, and whether the agent's previews open on their own). Each pick
 * applies at once. The desktop app adds its own page, Desktop app
 * (`settings.desktop.tsx`).
 *
 * Each choice is the app's own segmented control on every platform, the
 * phone apps included. A page holds one card of rows: its title already
 * names them, so the card has no heading of its own.
 */
import type { ReactNode } from 'react'

import { THEME_OPTIONS } from '@/components/theme-options'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { PanelRow } from '@/components/ui/panel-row'
import { ThemePickers } from '@/components/settings/ThemePickers'
import { SectionCard } from '@/components/ui/section-card'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useThemePreference } from '@/hooks/useThemePreference'
import { CHAT_WIDTHS, PREVIEW_OPENS, TEXT_SIZES, TRANSCRIPT_STYLES, useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'

/** A choice in words only: segments carry no icons (design/redesign.md, icons only on buttons without words). */
function SegmentedChoice<T extends string>({ label, options, value, onChange }: {
  label: string
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (next: T) => void
}) {
  return (
    <SegmentedControl
      label={label}
      value={value}
      onChange={onChange}
      options={options.map(({ value: option, label: optionLabel }) => ({ value: option, label: optionLabel }))}
    />
  )
}

/** The page's one card of rows. */
function Rows({ children }: { children: ReactNode }) {
  return (
    <SectionCard>
      <div className="divide-y divide-(--color-border-subtle)">{children}</div>
    </SectionCard>
  )
}

export function AppearanceSettingsPage() {
  const { preference, setPreference } = useThemePreference()
  const textSize = useDisplayPrefsStore((s) => s.textSize)
  const setTextSize = useDisplayPrefsStore((s) => s.setTextSize)
  return (
    <SettingsPage title="Appearance" description="How the app looks on this device. Each change applies at once.">
      <Rows>
        <PanelRow label="Theme" description="Follow the system, or always use light or dark.">
          <SegmentedChoice label="Theme" options={THEME_OPTIONS} value={preference} onChange={setPreference} />
        </PanelRow>
        <ThemePickers />
        <PanelRow label="Text size" description="On phones and tablets, the system text size adds to it.">
          <SegmentedChoice label="Text size" options={TEXT_SIZES} value={textSize} onChange={setTextSize} />
        </PanelRow>
      </Rows>
    </SettingsPage>
  )
}

export function ChatSettingsPage() {
  const chatWidth = useDisplayPrefsStore((s) => s.chatWidth)
  const setChatWidth = useDisplayPrefsStore((s) => s.setChatWidth)
  // A phone's chat already fills its screen.
  const phone = useIsPhone()
  const transcriptStyle = useDisplayPrefsStore((s) => s.transcriptStyle)
  const setTranscriptStyle = useDisplayPrefsStore((s) => s.setTranscriptStyle)
  const previewOpen = useDisplayPrefsStore((s) => s.previewOpen)
  const setPreviewOpen = useDisplayPrefsStore((s) => s.setPreviewOpen)
  return (
    <SettingsPage title="Session view" description="How sessions show on this device. Each change applies at once.">
      <Rows>
        <PanelRow label="Detail" description="Simple shows answers and folds the work. Full shows every step and number.">
          <SegmentedChoice label="Detail" options={TRANSCRIPT_STYLES} value={transcriptStyle} onChange={setTranscriptStyle} />
        </PanelRow>
        {!phone && (
          <PanelRow label="Chat width" description="Full lets sessions fill their panel, for wide tables and code.">
            <SegmentedChoice label="Chat width" options={CHAT_WIDTHS} value={chatWidth} onChange={setChatWidth} />
          </PanelRow>
        )}
        <PanelRow label="Open the Preview tab" description="When the agent shows a page.">
          <SegmentedChoice label="Open the Preview tab" options={PREVIEW_OPENS} value={previewOpen} onChange={setPreviewOpen} />
        </PanelRow>
      </Rows>
    </SettingsPage>
  )
}
