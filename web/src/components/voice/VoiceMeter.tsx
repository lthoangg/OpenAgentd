/**
 * The last few seconds of a voice, newest at the right: one bar for each
 * loudness the microphone reports (about 12 a second), a dot when it hears
 * nothing. Drawn on a canvas straight from the microphone's reports, so
 * talking renders nothing.
 */
import { useEffect, useRef, type RefObject } from 'react'

const BAR = 2
const GAP = 2

export function VoiceMeter({ meterRef, still }: {
  /** Takes each loudness, 0 to 1, while the meter is on screen. */
  meterRef: RefObject<((level: number) => void) | null>
  /** The microphone is off: what was heard stays as it is, muted by its colour. */
  still: boolean
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const levels = useRef<number[]>([])

  useEffect(() => {
    const draw = () => {
      const canvas = canvasRef.current
      const context = canvas?.getContext('2d')
      if (!canvas || !context) return
      const { clientWidth: width, clientHeight: height } = canvas
      const scale = window.devicePixelRatio || 1
      // Setting the size clears it too.
      canvas.width = Math.round(width * scale)
      canvas.height = Math.round(height * scale)
      context.scale(scale, scale)
      context.fillStyle = getComputedStyle(canvas).color
      const heard = levels.current
      for (let i = 0; i * (BAR + GAP) + BAR <= width; i++) {
        const tall = BAR + (height - BAR) * (heard.at(-1 - i) ?? 0)
        context.beginPath()
        context.roundRect(width - BAR - i * (BAR + GAP), (height - tall) / 2, BAR, tall, BAR / 2)
        context.fill()
      }
    }
    draw()
    if (still) return
    meterRef.current = (level) => {
      levels.current.push(level)
      if (levels.current.length > 400) levels.current.splice(0, 200)
      draw()
    }
    return () => { meterRef.current = null }
  }, [meterRef, still])

  return <canvas ref={canvasRef} aria-hidden="true" data-voice-meter="" className="h-4 min-w-0 flex-1" />
}
