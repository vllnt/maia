import { useEffect } from "react";

import type { ConnectionState } from "../../../connection";
import {
  useBootScreen,
  useConnectionState,
  useRetryNow,
  useUnconfirmedSignOut,
} from "../../../host";
import type { ShellBoot, ShellSource } from "../../../preview-shell";

/** The page's link to its Node and its Retry now, as the connection gives them. */
export type LiveLink = {
  readonly retryNow: () => void;
  readonly state: ConnectionState;
};

/**
 * The source with the page's link on it while the link is not connected:
 * the bar and the banner over the composer show it, and Retry now ends the
 * link's waits and reads the Node again.
 */
export const withLink = (
  link: LiveLink | undefined,
  source: ShellSource,
): ShellSource =>
  link === undefined || link.state.kind === "connected"
    ? source
    : {
        ...source,
        link: link.state,
        retryNow: () => {
          link.retryNow();
          source.refresh?.();
        },
      };

/** Hands the shell how the page's link to its Node stands (`useConnectionState`), and its Retry now. */
export const LiveLinkState = ({
  onLink,
}: {
  readonly onLink: (link: LiveLink) => void;
}) => {
  const state = useConnectionState();
  const retryNow = useRetryNow();
  useEffect(() => {
    onLink({ retryNow, state });
  }, [onLink, retryNow, state]);
  return null;
};

/** Hands the shell whether the Node left this tab's last sign-out unconfirmed: the bar says so. */
export const LiveUnconfirmedSignOut = ({
  onUnconfirmed,
}: {
  readonly onUnconfirmed: (unconfirmed: boolean) => void;
}) => {
  const unconfirmed = useUnconfirmedSignOut();
  useEffect(() => {
    onUnconfirmed(unconfirmed);
  }, [onUnconfirmed, unconfirmed]);
  return null;
};

/** Hands the shell the boot screen while a shell hosting the page has no Node; none otherwise. */
export const LiveBoot = ({
  onBoot,
}: {
  readonly onBoot: (boot?: ShellBoot) => void;
}) => {
  const boot = useBootScreen();
  useEffect(() => {
    onBoot(boot);
  }, [boot, onBoot]);
  return null;
};
