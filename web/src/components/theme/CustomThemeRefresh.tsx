/**
 * Keeps a picked theme in step with the server: after a plugin update its
 * new colours apply, and a removed theme goes back to the app's own.
 * Mounted only when a theme is picked (`routes/__root.tsx`).
 */
import { useEffect } from 'react'
import { readCustomTheme, setCustomTheme } from '@/lib/custom-theme'
import { useThemesQuery } from '@/queries/useThemesQuery'
import { refreshedChoice } from './theme-sets'

export function CustomThemeRefresh() {
  const { data } = useThemesQuery()
  useEffect(() => {
    if (!data) return
    const next = refreshedChoice(readCustomTheme(), data.themes)
    if (next) setCustomTheme(next)
  }, [data])
  return null
}
