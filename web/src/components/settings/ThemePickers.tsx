/**
 * Settings → Appearance: the theme for light and the theme for dark, from
 * the user's theme files and plugins, and the theme's gradient wash (off
 * until turned on). The Light / Dark / System setting above picks which
 * set shows; a theme cannot force one. Kept on this device, like the mode.
 */
import { useState } from 'react'
import { PanelRow } from '@/components/ui/panel-row'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { Switch } from '@/components/ui/switch'
import { readCustomTheme, setCustomTheme, type CustomThemeChoice } from '@/lib/custom-theme'
import { useThemesQuery } from '@/queries/useThemesQuery'
import { themeSet, themesFor, type ThemeMode } from '@/components/theme/theme-sets'

const PAPER = 'paper'

export function ThemePickers() {
  const { themes, supported } = useThemesQuery()
  const [choice, setChoice] = useState<CustomThemeChoice>(readCustomTheme)
  // A server without themes still shows a kept choice, so Paper stays one pick away.
  if (!supported && !choice.light && !choice.dark) return null
  const update = (next: CustomThemeChoice) => {
    setChoice(next)
    setCustomTheme(next)
  }
  const pick = (mode: ThemeMode) => (id: string) => {
    const entry = themes.find((t) => t.id === id)
    update({ ...choice, [mode]: id === PAPER || !entry ? null : themeSet(entry, mode) })
  }
  const hasWash = Boolean(choice.light?.wash || choice.dark?.wash)
  const picker = (mode: ThemeMode, label: string) => {
    const options = themesFor(themes, mode)
    const current = choice[mode]
    return (
      <PanelRow label={label} description={`Used when the mode is ${mode}.`}>
        <Dropdown aria-label={label} value={current?.id ?? PAPER} onValueChange={pick(mode)} trigger={current?.name ?? 'Paper'}>
          <DropdownItem value={PAPER}>Paper (built in)</DropdownItem>
          {options.map((t) => (
            <DropdownItem key={t.id} value={t.id}>{`${t.name ?? t.id} · ${t.source}`}</DropdownItem>
          ))}
        </Dropdown>
      </PanelRow>
    )
  }
  return (
    <>
      {picker('light', 'Light theme')}
      {picker('dark', 'Dark theme')}
      {hasWash && (
        <PanelRow label="Gradient wash" description="A soft seamless gradient and gradient frames from the theme across the app.">
          <Switch aria-label="Gradient wash" checked={choice.wash} onCheckedChange={(on) => update({ ...choice, wash: on })} />
        </PanelRow>
      )}
      {hasWash && choice.wash && (
        <PanelRow label="Wash intensity" description="Adjust gradient wash and frame strength live (25% to 200%).">
          <div className="flex items-center gap-2.5">
            <input
              type="range"
              aria-label="Wash intensity"
              min={25}
              max={200}
              step={5}
              value={Math.round((choice.washIntensity ?? 1) * 100)}
              onChange={(e) => update({ ...choice, washIntensity: Number(e.target.value) / 100 })}
              className="w-28 cursor-pointer accent-(--color-accent) sm:w-36"
            />
            <span className="w-10 text-right font-mono text-xs tabular-nums text-(--color-text-muted)">
              {Math.round((choice.washIntensity ?? 1) * 100)}%
            </span>
          </div>
        </PanelRow>
      )}
      {hasWash && choice.wash && (
        <PanelRow label="Breathing aurora" description="Gently drift the gradient wash and frames over time (off under reduced motion).">
          <Switch aria-label="Breathing aurora" checked={Boolean(choice.breathe)} onCheckedChange={(on) => update({ ...choice, breathe: on })} />
        </PanelRow>
      )}
      {hasWash && choice.wash && choice.breathe && (
        <PanelRow label="Breathing speed" description="Control how fast the aurora drifts (25% to 300%).">
          <div className="flex items-center gap-2.5">
            <input
              type="range"
              aria-label="Breathing speed"
              min={25}
              max={300}
              step={5}
              value={Math.round((choice.breatheSpeed ?? 1) * 100)}
              onChange={(e) => update({ ...choice, breatheSpeed: Number(e.target.value) / 100 })}
              className="w-28 cursor-pointer accent-(--color-accent) sm:w-36"
            />
            <span className="w-10 text-right font-mono text-xs tabular-nums text-(--color-text-muted)">
              {Math.round((choice.breatheSpeed ?? 1) * 100)}%
            </span>
          </div>
        </PanelRow>
      )}
    </>
  )
}
