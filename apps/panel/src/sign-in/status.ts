import type { SignIn } from "../platform/browser/index.js";

/** The page's sign-in state: `starting` until the session starts, then a sign-in outcome. */
export type SignInState = "starting" | SignIn;

/** The page's one sign-in state, which React reads through `useSyncExternalStore`. */
export type SignInStatus = {
  readonly current: () => SignInState;
  readonly set: (next: SignInState) => void;
  readonly subscribe: (listener: () => void) => () => void;
};

export const makeSignInStatus = (): SignInStatus => {
  let state: SignInState = "starting";
  const listeners = new Set<() => void>();
  return {
    current: () => state,
    set: (next) => {
      if (next === state) return;
      state = next;
      listeners.forEach((listener) => {
        listener();
      });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
