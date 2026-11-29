"use client";

import { type ReactNode, useId } from "react";

import { Card, CardContent, CardHeader, Heading, Skeleton } from "@vllnt/ui";

import { useSessionActions, useSessionGate } from "../host";
import { BootPanel } from "../preview-shell/frame-pages";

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

/** A shell's page while the shell still looks for its Node or starts it. */
const BootWaiting = () => (
  <main
    aria-busy="true"
    aria-label="Starting the Maia Node"
    className="mx-auto w-full max-w-md p-4"
  >
    <Skeleton className="h-10 w-full" />
  </main>
);

/**
 * Renders the app once signed in. A browser page without a session shows
 * the form that takes the sign-in link or its code and hands the text a
 * person pasted to the page's sign-in program. A shell's page shows the
 * boot screen while its Node is not ready, never the sign-in notice: the
 * shell holds the credential.
 */
export const SignInGate = ({ children }: { readonly children: ReactNode }) => {
  const gate = useSessionGate();
  const { signInWithPaste } = useSessionActions();
  switch (gate.kind) {
    case "app":
      return children;
    case "boot":
      return <BootPanel boot={gate.screen} />;
    case "sign-in":
      return <SignInNotice onSubmit={signInWithPaste} state={gate.state} />;
    case "waiting":
      return <BootWaiting />;
  }
};
