import type {
  ChildSupervision,
  SessionResumeResult,
  SessionShowResult,
  SessionStopResult,
} from "@maiaos/sdk";
import {
  cancelRemoteChildren,
  type ChildNodes,
  linkRemoteChild,
  type ParentNodeCalls,
  reconcileRemoteChildren,
  type ResumeCalls,
  type ResumeRequest,
  resumeSupervised as resumeSupervisedSession,
} from "@maiaos/sdk/node/effect";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import { LOCAL_NODE } from "../../command-line/input/index.js";
import {
  type CliNodeCall,
  type CliNodeEffect,
  type CliNodeResult,
  newCliIdentifier,
} from "../../local-node/index.js";

import type { ChildStop, EveryNode } from "./children.js";

/** What supervision asks of one Node: its typed call, its Session read and its stop. */
export type SupervisedNode = {
  readonly call?: CliNodeCall;
  readonly showSession: (sessionId: string) => CliNodeEffect<SessionShowResult>;
  readonly stopSession?: (input: {
    readonly expectedRevision: string;
    readonly sessionId: string;
  }) => CliNodeEffect<SessionStopResult>;
};

/** The Node registered under a name, or none. */
type NodeBinding = (name: string) => SupervisedNode | undefined;

/** The Node that holds the parent, and the Nodes the client reaches its children on, by the names it registered. */
export type SupervisionRoute = {
  readonly bindNode?: NodeBinding;
  readonly parent: SupervisedNode;
};

const unavailable = (message: string): CliNodeResult<never> => ({
  error: { code: "command_not_implemented", message, retryable: false },
  ok: false,
});

/** The parent's Node: each record takes a fresh command ID, so a retried cancel records again instead of replaying. */
const parentCalls = ({
  call,
  showSession,
}: SupervisedNode): ParentNodeCalls<Crypto.Crypto> => ({
  record: (parameters) =>
    call === undefined
      ? Effect.succeed(unavailable("Child supervision is unavailable."))
      : Effect.flatMap(newCliIdentifier("command"), (commandId) =>
          call("session.spawn.record", { ...parameters, commandId }),
        ),
  showSession,
});

const childNodes =
  (route: SupervisionRoute): ChildNodes<Crypto.Crypto> =>
  (node) => {
    const bound = route.bindNode?.(node);
    const stop = bound?.stopSession;
    if (bound === undefined || stop === undefined) return;
    return { showSession: bound.showSession, stopSession: stop };
  };

/** A supervision outcome as `session stop --children` lists a child: its Node and state, or why the child has not stopped. */
const asChildStop = ({
  error,
  node,
  orphanedAt,
  sessionId,
  state,
}: ChildSupervision): ChildStop => ({
  node,
  sessionId,
  ...(error === undefined ? {} : { error }),
  ...(orphanedAt === undefined ? {} : { orphanedAt }),
  ...(state === undefined ? {} : { state }),
});

/**
 * Cancels the parent's children on other Nodes through the SDK (D-236): a
 * Node that gives no answer by the fleet ask deadline has its child marked
 * orphaned on the parent's Node. Each outcome replaces what the fan-out
 * reported for the same child.
 */
export const cancelChildrenOnOtherNodes = (
  route: SupervisionRoute,
  parentSessionId: string,
  fannedOut: readonly ChildStop[],
): Effect.Effect<readonly ChildStop[], never, Crypto.Crypto> =>
  Effect.map(
    cancelRemoteChildren(
      parentCalls(route.parent),
      childNodes(route),
      parentSessionId,
    ),
    (supervised) => {
      if (!supervised.ok)
        return [...fannedOut, { error: supervised.error, node: LOCAL_NODE }];
      const ids = new Set(supervised.value.map(({ sessionId }) => sessionId));
      return [
        ...fannedOut.filter(
          ({ sessionId }) => sessionId === undefined || !ids.has(sessionId),
        ),
        ...supervised.value.map(asChildStop),
      ];
    },
  );

/** Reconciles the parent's orphaned children through the SDK, each with its Node's answer or still orphaned. */
export const reconcileChildren = (
  route: SupervisionRoute,
  parentSessionId: string,
): CliNodeEffect<readonly ChildStop[]> =>
  Effect.map(
    reconcileRemoteChildren(
      parentCalls(route.parent),
      childNodes(route),
      parentSessionId,
    ),
    (supervised) =>
      supervised.ok
        ? { ok: true, value: supervised.value.map(asChildStop) }
        : supervised,
  );

/** Links a child created on another Node to its parent on the parent's Node, so a later cancel can mark it orphaned. */
export const linkChild = (
  parent: SupervisedNode,
  link: {
    readonly childSessionId: string;
    readonly node: string;
    readonly parentSessionId: string;
  },
): CliNodeEffect<void> =>
  Effect.map(linkRemoteChild(parentCalls(parent), link), (linked) =>
    linked.ok ? { ok: true, value: undefined } : linked,
  );

/**
 * Resumes a Session through the SDK's one resume path (D-236, D-336): an
 * ended child waits for reconciliation, read from every Node this client
 * reaches, then carries `claim`.
 */
export const resumeSupervised = (
  everyNode: EveryNode<SupervisedNode>,
  calls: Pick<
    ResumeCalls<Crypto.Crypto>,
    "claim" | "resumeSession" | "showSession"
  >,
  input: ResumeRequest,
): CliNodeEffect<SessionResumeResult> =>
  resumeSupervisedSession(
    {
      ...calls,
      parentShows: (parentSessionId) =>
        Effect.map(
          everyNode((node) => node.showSession(parentSessionId)),
          (answers) =>
            answers.ok
              ? {
                  ok: true as const,
                  value: answers.value.map(({ result }) => result),
                }
              : answers,
        ),
    },
    input,
  );
