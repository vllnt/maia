/** The loopback port of the front proxy: the target of the operator's HTTPS front (D-311). */
export const FRONT_PORT = 4380;

/**
 * The two colours of the web app and the fixed loopback port of each (D-311).
 * `deploy/maia-web@.service` repeats the ports, and a test keeps both in step.
 */
export const COLOR_PORTS = { blue: 4381, green: 4382 } as const;

export type Color = keyof typeof COLOR_PORTS;

/** The colour that is not `color`: the one a swap starts. */
export const otherColor = (color: Color): Color =>
  color === "blue" ? "green" : "blue";
