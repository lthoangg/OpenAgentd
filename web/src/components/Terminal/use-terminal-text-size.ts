/**
 * useTerminalTextSize — the terminal's text size: the app's Text size, or
 * one picked on this device by a pinch or the ⋯ sheet's Larger and Smaller
 * text (``lib/terminal-font.ts``, 10–20px). Every terminal reads it
 * (``syncFontSize``). A change shows "Text size N" briefly over the
 * terminal, so a pinch says where it landed.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { clampTerminalFont, readTerminalFontOverride, terminalFontSize, writeTerminalFontOverride } from '@/lib/terminal-font'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { useTerminalStore } from '@/stores/useTerminalStore'

/** How long (ms) the size label stays after the last change. */
const LABEL_MS = 900

export function useTerminalTextSize() {
  const textSize = useDisplayPrefsStore((s) => s.textSize)
  const [picked, setPicked] = useState<number | null>(readTerminalFontOverride)
  // The size just set, while its label shows.
  const [shown, setShown] = useState<number | null>(null)
  const size = picked ?? terminalFontSize(textSize)
  const sizeRef = useRef(size)
  const pinchFrom = useRef(size)

  useEffect(() => {
    sizeRef.current = size
    useTerminalStore.getState().syncFontSize(size)
  }, [size])

  useEffect(() => {
    if (shown === null) return
    const timer = window.setTimeout(() => setShown(null), LABEL_MS)
    return () => window.clearTimeout(timer)
  }, [shown])

  /** Pick ``px`` (clamped) on this device, or ``null`` to follow Text size again. */
  const pick = useCallback((px: number | null) => {
    const next = px === null ? null : clampTerminalFont(px)
    if (next !== null && next === sizeRef.current && picked !== null) return
    setPicked(next)
    writeTerminalFontOverride(next)
    setShown(next ?? terminalFontSize(textSize))
  }, [picked, textSize])

  const pinch = {
    onPinchStart: useCallback(() => { pinchFrom.current = sizeRef.current }, []),
    onPinch: useCallback((scale: number) => pick(pinchFrom.current * scale), [pick]),
    onPinchEnd: useCallback(() => {}, []),
  }

  return { size, picked: picked !== null, shown, pick, pinch }
}
