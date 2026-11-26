import * as Effect from "effect/Effect";

import type {
  CliNodeCall,
  CliNodeEffect,
  CliNodeResult,
} from "../../local-node/index.js";

import type { EveryNode } from "./children.js";

/** What reading a parent's standing asks of one Node: the typed call. */
export type StandingDependencies = { readonly call?: CliNodeCall };

/** What a spawn claims of its parent for the caps (D-320): its depth, and its children on every Node but the destination, which counts its own (D-329). */
export type ParentStanding = {
  readonly children: { readonly live: number; readonly total: number };
  readonly depth: number;
};

const refused = (
  code: string,
  message: string,
  retryable = false,
): CliNodeResult<never> => ({ error: { code, message, retryable }, ok: false });

const showOn = (dependencies: StandingDependencies, sessionId: string) =>
  dependencies.call === undefined
    ? Effect.succeed(
        refused("command_not_implemented", "Spawn caps are unavailable."),
      )
    : dependencies.call("session.spawn-caps.show", { sessionId });

/** The parent's depth, as the Node that holds it counts it. */
const heldDepth = (
  dependencies: StandingDependencies,
  sessionId: string,
): CliNodeEffect<number> =>
  Effect.map(showOn(dependencies, sessionId), (held) => {
    if (!held.ok) return held;
    const depth = held.value.standing?.depth;
    return depth === undefined
      ? refused(
          "resource_not_found",
          `The Node addressed does not hold Session ${sessionId}.`,
        )
      : { ok: true, value: depth };
  });

type Answer = {
  readonly node: string;
  readonly result: Effect.Success<ReturnType<typeof showOn>>;
};

/** The children summed over every answer but the destination's; the first Node that did not answer refuses, naming it. */
const sumChildren = (
  answers: readonly Answer[],
  sessionId: string,
  destination: string,
): CliNodeResult<ParentStanding["children"]> => {
  const failed = answers.find(({ result }) => !result.ok);
  if (failed !== undefined && !failed.result.ok)
    return refused(
      failed.result.error.code,
      `Node ${failed.node} did not count the children of Session ${sessionId}: ${failed.result.error.message}`,
      failed.result.error.retryable,
    );
  return {
    ok: true,
    value: answers.reduce(
      (sum, { node, result }) => {
        const children =
          result.ok && node !== destination
            ? result.value.standing?.children
            : undefined;
        return {
          live: sum.live + (children?.live ?? 0),
          total: sum.total + (children?.total ?? 0),
        };
      },
      { live: 0, total: 0 },
    ),
  };
};

/**
 * The parent's depth, from the Node that holds it, and its children summed
 * over this machine's Node and every registered one but the destination,
 * which adds its own count when it creates the child. A Node that does not
 * answer refuses the spawn, naming that Node: a child it holds could pass a
 * cap, so the count fails closed.
 */
export const readParentStanding = (
  holder: StandingDependencies,
  everyNode: EveryNode<StandingDependencies>,
  {
    destination,
    sessionId,
  }: { readonly destination: string; readonly sessionId: string },
): CliNodeEffect<ParentStanding> =>
  Effect.gen(function* () {
    const depth = yield* heldDepth(holder, sessionId);
    if (!depth.ok) return depth;
    const answers = yield* everyNode((node) => showOn(node, sessionId));
    if (!answers.ok) return answers;
    const children = sumChildren(answers.value, sessionId, destination);
    if (!children.ok) return children;
    return {
      ok: true,
      value: { children: children.value, depth: depth.value },
    };
  });
