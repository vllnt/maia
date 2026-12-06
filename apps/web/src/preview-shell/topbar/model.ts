import type { ReleaseChannel } from "../frame";
import type { InboxKind } from "../inbox";

import type { UsageMeter } from "..";

/**
 * What the menu bar renders: plain data, like the rest of the preview shell.
 * Mock data fills it today (`mock.ts`). The Node reports an actor and never a
 * display name, so `TopBarUser` has no SDK source yet; notifications are the
 * Inbox's open items (`notificationsOf`) plus a client-side read mark; usage
 * reads the executors' meters.
 */

/*
 * The Workspaces and the executors' meters are the shell's own types
 * (`Workspace`, `UsageMeter`), so the bar and the rail read one list.
 */

/** The person at this browser, as the avatar menu shows them. */
export type TopBarUser = {
  /** Without the leading `@`. */
  readonly handle: string;
  /** Absent: the avatar shows the name's initials. */
  readonly imageUrl?: string;
  readonly name: string;
};

/** The link between this browser and its Node. */
export type NodeState = "connected" | "offline" | "reconnecting";

export type NodeConnection = {
  readonly name: string;
  readonly state: NodeState;
};

/** What an Inbox item asks of the person; the Inbox owns the list of kinds. */
export type NotificationKind = InboxKind;

export type NotificationItem = {
  /** One line under the title. */
  readonly detail?: string;
  /** Where the row goes. */
  readonly href: string;
  readonly id: string;
  readonly kind: NotificationKind;
  readonly read: boolean;
  readonly title: string;
  /** The age as printed: `40m ago`. */
  readonly when: string;
};

/** A Session the Go menu offers again. */
export type RecentSession = {
  readonly href: string;
  readonly id: string;
  readonly title: string;
};

/** The badge beside `Maia` for each channel; Stable wears none. */
export const CHANNEL_LABEL: Readonly<
  Record<ReleaseChannel, string | undefined>
> = { dev: "Dev", nightly: "Nightly", stable: undefined };

export type TopBarData = {
  /** The release channel of the running app; absent reads Stable. */
  readonly channel?: ReleaseChannel;
  /** The checkout a dev Node runs from (`branch@0123456`), beside the badge. */
  readonly checkout?: string;
  readonly node: NodeConnection;
  readonly notifications: readonly NotificationItem[];
  readonly recentSessions: readonly RecentSession[];
  /** This tab signed out, but the Node did not confirm it ended the session: the bar says so. */
  readonly revocation?: "unconfirmed";
  /** The executors' meters, as the rail's foot has them. */
  readonly usage: readonly UsageMeter[];
  readonly user: TopBarUser;
};
