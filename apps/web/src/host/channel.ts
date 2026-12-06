import { useMemo } from "react";

import type { LocalNodeStatusResult } from "@maiaos/sdk";
import type { ShellChannel } from "@maiaos/sdk/shell";
import { Effect, Option } from "effect";

import { type Connection, type Fault, readNode } from "../connection";

import { useHost } from "./context";
import { useResource } from "./use-resource";

/**
 * The release channel a page shows (D-381: one rule for every host). A
 * shell names its own app's channel. A browser tab has no app of its own,
 * so the Node that served it decides by its profile, the one each Desktop
 * app gives its Node: `nightly` is Nightly, `dev` and a dev worktree's
 * `dev-<name>-<6 hex>` are Dev, and any other profile is Stable.
 * @param shell - the shell's channel; none in a browser
 * @param nodeProfile - the Node's `node.status` profile, when it answered
 * @returns the channel to show
 */
export const channelOf = (
  shell: ShellChannel | undefined,
  nodeProfile: string | undefined,
): ShellChannel => {
  if (shell !== undefined) return shell;
  if (nodeProfile === "nightly") return "nightly";
  return nodeProfile === "dev" || WORKTREE_PROFILE.test(nodeProfile ?? "")
    ? "dev"
    : "stable";
};

/** The profile `pnpm dev:worktree` gives a worktree's Node. */
const WORKTREE_PROFILE = /^dev-[a-z0-9][a-z0-9-]*-[0-9a-f]{6}$/u;

type Checkout = LocalNodeStatusResult["checkout"];

/**
 * What the bar shows of a dev Node's checkout: `branch@0123456`, or the
 * short commit alone on a detached HEAD.
 * @param checkout - the Node's `node.status` checkout, when it sent one
 * @returns the label; none without a checkout
 */
export const checkoutLabel = (checkout?: Checkout): string | undefined => {
  if (checkout === undefined) return undefined;
  const commit = checkout.commit.slice(0, 7);
  return checkout.branch === undefined
    ? commit
    : `${checkout.branch}@${commit}`;
};

/** The build a page shows: its release channel and a dev Node's checkout. */
export type PageBuild = {
  readonly channel: ShellChannel;
  readonly checkout?: string;
};

type NodeBuild = { readonly checkout: Checkout; readonly profile: string };

const NO_PROFILE: Effect.Effect<Option.Option<NodeBuild>> = Effect.succeedNone;

const readNodeProfile = readNode((client, options) =>
  client.status(options),
).pipe(
  Effect.map(({ checkout, profile }) => Option.some({ checkout, profile })),
);

/**
 * The page's release channel: the shell's capability in a shell window,
 * else the Node's profile, read once, with the checkout a dev Node names. A
 * shell window reads no profile.
 * @returns the build to show; Stable until the Node answers
 */
export const useChannel = (): PageBuild => {
  const { shell } = useHost();
  const shellChannel = shell?.capabilities.channel;
  const program = useMemo<
    Effect.Effect<Option.Option<NodeBuild>, Fault, Connection>
  >(
    () => (shellChannel === undefined ? readNodeProfile : NO_PROFILE),
    [shellChannel],
  );
  const read = useResource(program, "offline");
  const node =
    read.status === "ready" ? Option.getOrUndefined(read.value) : undefined;
  const checkout = checkoutLabel(node?.checkout);
  return {
    channel: channelOf(shellChannel, node?.profile),
    ...(checkout === undefined ? {} : { checkout }),
  };
};
