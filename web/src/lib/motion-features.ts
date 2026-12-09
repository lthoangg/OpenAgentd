/**
 * framer-motion's animation features (animate, exit, gestures, drag, layout),
 * loaded after startup by the `LazyMotion` in `main.tsx`. Components use `m`,
 * which renders without them; until they arrive nothing animates and an
 * exiting element is removed at once, so the first screen never waits.
 */
export { domMax as default } from 'framer-motion'
