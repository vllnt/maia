"use client";

import { type ReactNode, useId } from "react";

import { Card, CardContent, CardHeader, Heading } from "@vllnt/ui";

import { useSessionActions, useSignInState } from "../host";

import { SignInForm } from "./form";
import { noticeText, type Unsigned } from "./notice";

/** The page without a session: why, and the field that takes the link `maia panel open` printed. */
export const SignInNotice = ({
  onSubmit,
  state,
}: {
  readonly onSubmit: (pasted: string) => void;
  readonly state: Unsigned;
}) => {
  const reasonId = useId();
  const { heading, reason, refused, takesLink } = noticeText(state);
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md items-center p-4">
      <Card className="w-full" data-state={state}>
        <CardHeader>
          <Heading level={1} size={3}>
            {heading}
          </Heading>
        </CardHeader>
        <CardContent className="space-y-4">
          <p id={reasonId} key={state} role={refused ? "alert" : undefined}>
            {reason}
          </p>
          {takesLink ? (
            <SignInForm
              onSubmit={onSubmit}
              {...(refused ? { errorId: reasonId } : {})}
            />
          ) : null}
        </CardContent>
      </Card>
    </main>
  );
};

/**
 * Renders the app once signed in, and the sign-in notice otherwise. A page
 * without a session shows the form that takes the sign-in link or its code
 * and hands the text a person pasted to the page's sign-in program.
 */
export const SignInGate = ({ children }: { readonly children: ReactNode }) => {
  const state = useSignInState();
  const { signInWithPaste } = useSessionActions();
  return state === "signed-in" ? (
    children
  ) : (
    <SignInNotice onSubmit={signInWithPaste} state={state} />
  );
};
