import { memo } from 'react'

import { poseFrames, spriteRects, SPRITE_COLUMNS, SPRITE_ROWS } from './sprites'
import type { PetCharacter, PetColour, PetPose } from './state'

/**
 * One pose of a character: each frame is an SVG of crisp pixel rects (pet.css
 * shows them in turn). Memoised: about a hundred rects per frame are built
 * again only when the character, pose or colour changes, not on every render
 * of the pet (a walk, a bubble, a hover).
 */
export const Sprite = memo(function Sprite({ character, pose, colour }: { character: PetCharacter; pose: PetPose; colour: PetColour }) {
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
})
