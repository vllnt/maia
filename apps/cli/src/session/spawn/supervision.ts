import type {
  DescendantSupervision,
  SessionListResult,
  SessionResumeResult,
  SessionShowResult,
  SessionSpawnRecordResult,
  SessionStopResult,
} from "@maiaos/sdk";
import {
  cancelSubtree,
  linkRemoteChild,
  type ParentNodeCalls,
  reconcileSubtree,
  type ResumeCalls,
  type ResumeRequest,
  resumeSupervised as resumeSupervisedSession,
  type SupervisedFleet,
} from "@maiaos/sdk/node/effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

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

/** A Node a subtree may be on: supervision also lists a Session's children there. */
type WalkedNode = SupervisedNode & {
  readonly listSessions: (input: {
    readonly afterCursor?: string;
    readonly limit: number;
    readonly parentSessionId: string;
  }) => CliNodeEffect<SessionListResult>;
};

/** The Node registered under a name, or none. */
type BoundNode = (name: string) => undefined | WalkedNode;

/** The Node that holds the parent, by name, the Nodes this client reaches, by the names it registered, and how to bind each. */
export type SupervisionRoute = {
  readonly bindNode: BoundNode;
  readonly names: readonly string[];
  readonly node: string;
};

const unavailable = (message: string): CliNodeResult<never> => ({
  error: { code: "command_not_implemented", message, retryable: false },
  ok: false,
});

/** The parent's Node: each record takes a fresh command ID, so a retried cancel records again instead of replaying. */
const parentCalls = ({
  call,
  showSession,
}: SupervisedNode): ParentNodeCalls<SecureRandom.SecureRandom> => ({
  record: (parameters) =>
    call === undefined
      ? Effect.succeed(unavailable("Child supervision is unavailable."))
      : Effect.flatMap(newCliIdentifier("command"), (commandId) =>
          call("session.spawn.record", { ...parameters, commandId }),
        ),
  showSession,
});

/** The fleet as the SDK walks it: any Node may hold a Session of the subtree, and so its children and their links. */
const fleetOf = ({
  bindNode,
  names,
  node,
}: SupervisionRoute): SupervisedFleet<SecureRandom.SecureRandom> => ({
  names: [...new Set([node, ...names])],
  node: (name) => {
    const bound = bindNode(name);
    return (
      bound && {
        ...parentCalls(bound),
        listChildren: bound.listSessions,
        stopSession:
          bound.stopSession ??
          (() => Effect.succeed(unavailable("Session stop is unavailable."))),
      }
    );
  },
});

/** A supervision line as `session stop --children` lists it: a Session with its Node, parent and state, or why it has not stopped; or a Node that gave no answer. */
const asChildStop = (line: DescendantSupervision): ChildStop => {
  if (!("outcome" in line)) return line;
  const { outcome: _outcome, ...child } = line;
  return child;
};

/**
 * Cancels every Session below the parent through the SDK (D-236, D-389): its
 * children, theirs, and on down, each asked on its own Node. A Node that
 * gives no answer by the fleet ask deadline has its child marked orphaned on
 * the Node that holds that child's parent. A pass the parent's Node refused
 * asked no Session: its one line names the parent with that Node's refusal,
 * so the command never reads as a clean stop.
 */
export const cancelChildren = (
  route: SupervisionRoute,
  parentSessionId: string,
): Effect.Effect<readonly ChildStop[], never, SecureRandom.SecureRandom> =>
  Effect.map(
    cancelSubtree(fleetOf(route), {
      node: route.node,
      sessionId: parentSessionId,
    }),
    (supervised) =>
      supervised.ok
        ? supervised.value.map(asChildStop)
        : [
            {
              error: {
                ...supervised.error,
                message: `Nothing below ${parentSessionId} was asked: ${supervised.error.message}`,
              },
              node: route.node,
            },
          ],
  );

/**
 * Reconciles the subtree below the parent through the SDK. Once the parent
 * has ended, the pass asks every Node again and what still runs below it gets
 * its stop; each orphan comes back with its Node's answer or still orphaned.
 */
export const reconcileChildren = (
  route: SupervisionRoute,
  parentSessionId: string,
): CliNodeEffect<readonly ChildStop[]> =>
  Effect.map(
    reconcileSubtree(fleetOf(route), {
      node: route.node,
      sessionId: parentSessionId,
    }),
    (supervised) =>
      supervised.ok
        ? { ok: true, value: supervised.value.map(asChildStop) }
        : supervised,
  );

/** Links a child created on another Node to its parent on the parent's Node, so a later cancel can mark it orphaned; returns the child as that Node records it. */
export const linkChild = (
  parent: SupervisedNode,
  link: {
    readonly childSessionId: string;
    readonly node: string;
    readonly parentSessionId: string;
  },
): CliNodeEffect<SessionSpawnRecordResult["child"]> =>
  Effect.map(linkRemoteChild(parentCalls(parent), link), (linked) =>
    linked.ok ? { ok: true, value: linked.value.child } : linked,
  );

/**
 * Resumes a Session through the SDK's one resume path (D-236, D-336): an
 * ended child waits for reconciliation, read from every Node this client
 * reaches, then carries `claim`.
 */
export const resumeSupervised = (
  everyNode: EveryNode<SupervisedNode>,
  calls: Pick<
    ResumeCalls<SecureRandom.SecureRandom>,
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
