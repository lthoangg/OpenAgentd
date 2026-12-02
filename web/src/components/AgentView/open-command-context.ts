/**
 * Opens a background command's output in the dock, for the transcript that
 * started it. The transcript provides it with its own session bound, and
 * only where a dock can show the tab (a workspace is open); rows read
 * ``null`` elsewhere and offer nothing to click.
 */
import { createContext, useContext } from 'react'

export type OpenCommand = (number: number, title: string) => void

export const OpenCommandContext = createContext<OpenCommand | null>(null)

export function useOpenCommand(): OpenCommand | null {
  return useContext(OpenCommandContext)
}
