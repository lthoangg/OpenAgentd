import { poseFrames, spriteRects, SPRITE_COLUMNS, SPRITE_ROWS } from './sprites'
import type { PetCharacter, PetColour, PetPose } from './state'

/** One pose of a character: each frame is an SVG of crisp pixel rects (pet.css shows them in turn). */
export function Sprite({ character, pose, colour }: { character: PetCharacter; pose: PetPose; colour: PetColour }) {
  const frames = poseFrames(character, pose)
  return (
    <>
      {frames.map((rows, i) => (
        <svg
          key={i}
          className={`pet-frame pet-frame--${i}`}
          viewBox={`0 0 ${SPRITE_COLUMNS} ${SPRITE_ROWS}`}
          shapeRendering="crispEdges"
          aria-hidden="true"
        >
          {spriteRects(rows, colour).map((r) => (
            <rect key={`${r.x}-${r.y}`} x={r.x} y={r.y} width={1} height={1} fill={r.fill} />
          ))}
        </svg>
      ))}
    </>
  )
}
