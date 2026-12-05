"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

import type { SignInState } from "@maiaos/sdk/browser/effect";
import { Effect, Fiber, Stream, SubscriptionRef } from "effect";

import {
  bootScreenOf,
  type BootScreenText,
  type BootState,
  type PairInput,
} from "./boot";
import { useHost, useSignInState } from "./context";
import type { HostPage } from "./shell-page";

/** The boot screen as a page shows it: its words, Retry, and Pair while the shell asks for a pairing. */
export type BootScreen = Omit<BootScreenText, "pairing"> & {
  readonly onRetry: () => void;
  readonly pairing?: NonNullable<BootScreenText["pairing"]> & {
    readonly onPair: (input: PairInput) => void;
  };
};

const NO_BOOT: BootState = { instanceId: "", step: "ready" };

const noBoot = () => NO_BOOT;

const leave = () => {
  // A browser has no boot screen to follow.
};

/** Where the boot screen stands, at each change; `ready` in a browser. */
const useBootState = ({ runtime, shell }: HostPage): BootState => {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (shell === undefined) return leave;
      const fiber = runtime.runFork(
        Stream.runForEach(SubscriptionRef.changes(shell.boot.state), () =>
          Effect.sync(listener),
        ),
      );
      return () => {
        runtime.runFork(Fiber.interrupt(fiber));
      };
    },
    [runtime, shell],
  );
  return useSyncExternalStore(
    subscribe,
    () =>
      shell === undefined
        ? NO_BOOT
        : Effect.runSync(SubscriptionRef.get(shell.boot.state)),
    noBoot,
  );
};

/**
 * What stands in front of the app while it has no session:
 * - `app`: signed in, the app shows;
 * - `boot`: a shell hosts the page and its Node is not ready, so the boot screen shows;
 * - `waiting`: a shell hosts the page and still looks for its Node or starts it;
 * - `sign-in`: a browser page without a session, so the sign-in notice shows.
 * A shell holds the credential, so its page never shows the sign-in notice.
 */
export type SessionGate =
  | { readonly kind: "app" }
  | { readonly kind: "boot"; readonly screen: BootScreen }
  | {
      readonly kind: "sign-in";
      readonly state: Exclude<SignInState, "signed-in">;
    }
  | { readonly kind: "waiting" };

/** The gate for a sign-in state, on a page a shell hosts or not, with the boot screen when there is one. */
export const sessionGateOf = (
  state: SignInState,
  hosted: boolean,
  screen?: BootScreen,
): SessionGate => {
  if (state === "signed-in") return { kind: "app" };
  if (!hosted) return { kind: "sign-in", state };
  return screen === undefined ? { kind: "waiting" } : { kind: "boot", screen };
};

/** The page's gate now, at each change of its sign-in or its boot screen. */
export const useSessionGate = (): SessionGate => {
  const hosted = useHost().shell !== undefined;
  const state = useSignInState();
  const screen = useBootScreen();
  return sessionGateOf(state, hosted, screen);
};

/**
 * The boot screen of a page a shell hosts, while the Node is not ready.
 * None in a browser, while the shell still looks for the Node or starts it,
 * and once the Node is ready.
 */
export const useBootScreen = (): BootScreen | undefined => {
  const page = useHost();
  const { runtime, shell } = page;
  const state = useBootState(page);
  return useMemo(() => {
    if (shell === undefined) return;
    const text = bootScreenOf(
      state,
      shell.capabilities,
      Effect.runSync(shell.boot.profile),
    );
    if (text === undefined) return;
    const { pairing, ...rest } = text;
    const onPair = (input: PairInput) => {
      runtime.runFork(shell.boot.pair(input));
    };
    return {
      ...rest,
      onRetry: () => {
        runtime.runFork(shell.boot.retry);
      },
      ...(pairing === undefined ? {} : { pairing: { ...pairing, onPair } }),
    };
  }, [runtime, shell, state]);
};
