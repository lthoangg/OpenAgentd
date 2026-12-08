/**
 * The theme choices every theme control offers (Settings → Appearance, the
 * drawer's toggle, the phone's toolbar, the palette), in one place.
 */
import { Monitor, Moon, Sun } from 'lucide-react'
import type { ThemePreference } from '@/lib/theme'

export const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference
  label: string
  Icon: typeof Monitor
}> = [
  { value: 'system', label: 'System', Icon: Monitor },
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
]
