const ignore = (): undefined => undefined;

/** Native builds have no hardware-keyboard listener yet, so Escape never arrives. */
export const dismissOnEscape = (_dismiss: () => void): (() => void) => ignore;
