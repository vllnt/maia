import type { KeyboardPort } from "../features/cockpit";

const ignore = (): undefined => undefined;

/** Native builds have no global hardware-keyboard listener yet. */
export const platformKeyboard: KeyboardPort = {
  available: false,
  mac: false,
  subscribe: () => ignore,
};
