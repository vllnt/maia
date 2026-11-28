"use client";

import { NOT_CONNECTED, useAccountActions } from "./actions";

import { ConfirmDialog, type WithParts } from "..";

/** The name of the Node this browser uses, for the question. */
const nodeNameOf = (data: WithParts<"node">): string =>
  data.browserNodes?.find(({ current }) => current)?.name ?? data.node.profile;

/**
 * The confirmation before this browser signs out, shared by the Account page
 * and the list of signed-in browsers: Confirm ends the session at the Node,
 * and the page shows the sign-in again. Without a connection it says so.
 */
export const SignOutDialog = ({
  data,
  onDone,
  onOpenChange,
  open,
}: {
  readonly data: WithParts<"node">;
  readonly onDone: (note: string) => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
}) => {
  const actions = useAccountActions();
  return (
    <ConfirmDialog
      confirm="Sign out"
      description="This ends the session of this browser at the Node. Devices paired with the Node stay signed in. To sign in again you need a passkey or a new sign-in link from the Node."
      onConfirm={() => {
        if (actions === undefined) onDone(NOT_CONNECTED);
        else actions.signOut();
      }}
      onOpenChange={onOpenChange}
      open={open}
      title={`Sign out of ${nodeNameOf(data)}?`}
    />
  );
};
