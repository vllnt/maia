import { type CommandRun, useCommand } from "../command/index.js";

/**
 * The host's sign-out. It settles once the host has signed the page out and
 * handles its own failures; the shell holds no credential and never touches
 * storage or the network.
 */
export type SignOut = () => Promise<void>;

/** The control itself: disabled while the sign-out `running`. */
export const SignOutButton = ({
  onPress,
  running,
}: {
  readonly onPress: () => void;
  readonly running: boolean;
}) => (
  <button disabled={running} onClick={onPress} type="button">
    Sign out
  </button>
);

/** Runs the host's `signOut` on a press, one run at a time, through the command hook. */
export const SignOutControl = ({ signOut }: { readonly signOut: SignOut }) => {
  const run: CommandRun<void, void> = signOut;
  const { start, state } = useCommand(run);
  return (
    <SignOutButton
      onPress={() => {
        start();
      }}
      running={state.status === "running"}
    />
  );
};
