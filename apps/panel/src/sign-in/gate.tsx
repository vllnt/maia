import { type ReactNode, useId, useSyncExternalStore } from "react";

import type { SignInState, SignInStatus } from "@maiaos/sdk/browser/effect";

import { SignInForm } from "./form.js";

type Unsigned = Exclude<SignInState, "signed-in">;

/**
 * True when the Node did not confirm it ended the session of this page's
 * last sign-out, which React reads through `useSyncExternalStore`.
 */
export type UnconfirmedSignOut = {
  readonly current: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
};

const REASONS: Record<Unsigned, string> = {
  refused:
    "The Node did not accept this sign-in link. A link works once, and only for a short time.",
  "signed-out": "This page has no session with the Node, or its session ended.",
  starting: "Signing in to this Node…",
};

/** What the page says when the Node did not confirm it ended the session that signed out. */
const UNCONFIRMED =
  "Revocation unconfirmed: this page is signed out, but the Node did not confirm it ended the session. The Node ends it when it expires.";

/** The panel without a session: why, and the field that takes the link `maia panel open` printed. */
const SignInAgain = ({
  onSubmit,
  state,
  unconfirmed,
}: {
  readonly onSubmit: (pasted: string) => void;
  readonly state: Unsigned;
  readonly unconfirmed: boolean;
}) => {
  const reasonId = useId();
  return (
    <main className="shell-main sign-in-page" id="main">
      <section className="notice" data-state={state}>
        <h1>{state === "starting" ? "Signing in" : "Sign in again"}</h1>
        <p
          id={reasonId}
          key={state}
          role={state === "refused" ? "alert" : undefined}
        >
          {REASONS[state]}
        </p>
        {state === "signed-out" && unconfirmed ? (
          <p role="status">{UNCONFIRMED}</p>
        ) : null}
        {state === "starting" ? null : (
          <SignInForm
            onSubmit={onSubmit}
            {...(state === "refused" ? { errorId: reasonId } : {})}
          />
        )}
      </section>
    </main>
  );
};

const leave = () => {
  // Nothing to stop following.
};
const NOT_WATCHED: UnconfirmedSignOut = {
  current: () => false,
  subscribe: () => leave,
};

/**
 * Renders the panel once signed in, and the sign-in notice otherwise. A page
 * without a session shows the form that takes the sign-in link or its code
 * and hands the text a person pasted to `onSubmit`. After a sign-out the Node
 * did not confirm (`unconfirmedSignOut`), the notice says so.
 */
export const SignInGate = ({
  children,
  onSubmit,
  status,
  unconfirmedSignOut = NOT_WATCHED,
}: {
  readonly children: ReactNode;
  readonly onSubmit: (pasted: string) => void;
  readonly status: SignInStatus;
  readonly unconfirmedSignOut?: UnconfirmedSignOut;
}) => {
  const state = useSyncExternalStore(
    status.subscribe,
    status.current,
    status.current,
  );
  const unconfirmed = useSyncExternalStore(
    unconfirmedSignOut.subscribe,
    unconfirmedSignOut.current,
    unconfirmedSignOut.current,
  );
  return state === "signed-in" ? (
    children
  ) : (
    <SignInAgain onSubmit={onSubmit} state={state} unconfirmed={unconfirmed} />
  );
};
