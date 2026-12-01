// Typed easing tuples for motion/react choreography, mirroring the CSS easing
// tokens in theme.css. motion can't read CSS custom properties, so JS-driven
// motion imports these constants to stay on the same curves as the
// `ease-(--ease-*)` utility classes. Typed as fixed tuples so motion's
// `Transition` reads them as bezier curves rather than a widened `number[]`.
// If a token value changes in theme.css, change it here in the same commit.

/** Mirrors `--ease-emphasized`: the long-tail settle most entrances use. */
export const EASE_EMPHASIZED: [number, number, number, number] = [
  0.22, 1, 0.36, 1,
];

/** Mirrors `--ease-standard`: the neutral material curve. */
export const EASE_STANDARD: [number, number, number, number] = [0.4, 0, 0.2, 1];

/** Mirrors `--ease-spring`: a gentle overshoot for playful pops. */
export const EASE_SPRING: [number, number, number, number] = [
  0.34, 1.56, 0.64, 1,
];
