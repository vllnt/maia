import { useMemo } from "react";

import type { LocalNodeStatusResult } from "@maiaos/sdk";
import type { ShellChannel } from "@maiaos/sdk/shell";
import { Effect } from "effect";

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

type SourceCheckout = LocalNodeStatusResult["sourceCheckout"];

/**
 * What the bar shows of a dev Node's source checkout: `branch@0123456`, or
 * the short commit alone on a detached HEAD.
 * @param checkout - the Node's `node.status` source checkout, when it sent one
 * @returns the label; none without a source checkout
 */
export const checkoutLabel = (
  checkout?: SourceCheckout,
): string | undefined => {
  if (checkout === undefined) return undefined;
  const commit = checkout.commit.slice(0, 7);
  return checkout.branch === undefined
    ? commit
    : `${checkout.branch}@${commit}`;
};

/**
 * What About shows of the running build: the shell's app, none in a
 * browser, which the Node serves; and the Node's release and commit once
 * it answered (a dev Node's checkout commit when it embeds none).
 */
export type BuildFacts = {
  readonly app?: { readonly commit?: string; readonly version?: string };
  readonly node?: { readonly commit?: string; readonly version?: string };
};

/** The build a page shows: its release channel, a dev Node's checkout and what About names. */
export type PageBuild = {
  readonly about: BuildFacts;
  readonly channel: ShellChannel;
  readonly checkout?: string;
};

type NodeBuild = Pick<
  LocalNodeStatusResult,
  "commit" | "profile" | "sourceCheckout" | "version"
>;

const readNodeBuild: Effect.Effect<NodeBuild, Fault, Connection> = readNode(
  (client, options) => client.status(options),
).pipe(
  Effect.map(({ commit, profile, sourceCheckout, version }) => ({
    ...(commit === undefined ? {} : { commit }),
    profile,
    ...(sourceCheckout === undefined ? {} : { sourceCheckout }),
    ...(version === undefined ? {} : { version }),
  })),
);

/** A record of the fields that have a value. */
const defined = (fields: Readonly<Record<string, string | undefined>>) =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );

/**
 * The page's release channel: the shell's capability in a shell window,
 * else the Node's profile, with the checkout a dev Node names in a browser,
 * and the versions and commits About shows. It reads the Node's status once.
 * @returns the build to show; Stable until the Node answers
 */
export const useChannel = (): PageBuild => {
  const { shell } = useHost();
  const capabilities = shell?.capabilities;
  const read = useResource(readNodeBuild, "offline");
  const node = read.status === "ready" ? read.value : undefined;
  const inShell = capabilities !== undefined;
  const checkout = inShell ? undefined : checkoutLabel(node?.sourceCheckout);
  const answered = node !== undefined;
  const appVersion = capabilities?.version;
  const appCommit = capabilities?.buildCommit;
  const nodeVersion = node?.version;
  const nodeCommit = node?.commit ?? node?.sourceCheckout?.commit;
  const about = useMemo<BuildFacts>(
    () => ({
      ...(inShell
        ? { app: defined({ commit: appCommit, version: appVersion }) }
        : {}),
      ...(answered
        ? { node: defined({ commit: nodeCommit, version: nodeVersion }) }
        : {}),
    }),
    [answered, appCommit, appVersion, inShell, nodeCommit, nodeVersion],
  );
  return {
    about,
    channel: channelOf(capabilities?.channel, node?.profile),
    ...(checkout === undefined ? {} : { checkout }),
  };
};
