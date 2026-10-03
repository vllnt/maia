const ignore = (): undefined => undefined;

/** Native builds have no hardware-keyboard listener yet, so no key arrives. */
export const dismissOnKey = (_dismiss: () => void): (() => void) => ignore;
