import { type ReactNode, useId, useSyncExternalStore } from "react";

import type { SignInState, SignInStatus } from "@maiaos/sdk/browser/effect";

import { SignInForm } from "./form.js";

type Unsigned = Exclude<SignInState, "signed-in">;

const REASONS: Record<Unsigned, string> = {
  refused:
    "The Node did not accept this sign-in link. A link works once, and only for a short time.",
  "signed-out": "This page has no session with the Node, or its session ended.",
  starting: "Signing in to this Node…",
};

/** The panel without a session: why, and the field that takes the link `maia panel open` printed. */
const SignInAgain = ({
  onSubmit,
  state,
}: {
  readonly onSubmit: (pasted: string) => void;
  readonly state: Unsigned;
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

/**
 * Renders the panel once signed in, and the sign-in notice otherwise. A page
 * without a session shows the form that takes the sign-in link or its code
 * and hands the text a person pasted to `onSubmit`.
 */
export const SignInGate = ({
  children,
  onSubmit,
  status,
}: {
  readonly children: ReactNode;
  readonly onSubmit: (pasted: string) => void;
  readonly status: SignInStatus;
}) => {
  const state = useSyncExternalStore(
    status.subscribe,
    status.current,
    status.current,
  );
  return state === "signed-in" ? (
    children
  ) : (
    <SignInAgain onSubmit={onSubmit} state={state} />
  );
};
