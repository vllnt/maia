import type { ProtocolError } from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeResult } from "../../local-node/index.js";

/** One read on this machine's Node and every registered remote Node, each answer labeled with its Node; the caller injects it, which keeps the fleet out of the command-tree cycle. */
export type EveryNode<TDependencies> = <TValue>(
  read: (dependencies: TDependencies) => CliNodeEffect<TValue>,
) => CliNodeEffect<
  readonly {
    readonly node: string;
    readonly result: CliNodeResult<TValue>;
  }[]
>;

/**
 * What supervision found for one Session below a parent, at any depth
 * (D-389), or for a Node that gave no answer: the error comes with its Node,
 * and no Session counts as stopped without that answer. `parentSessionId`
 * names the Session's own parent. A Session its Node left unanswered by the
 * fleet ask deadline carries the instant its parent's Node marked it
 * orphaned (D-SPAWN).
 */
export type ChildStop = {
  readonly error?: ProtocolError;
  readonly node: string;
  readonly orphanedAt?: string;
  readonly parentSessionId?: string;
  readonly sessionId?: string;
  readonly state?: string;
};
