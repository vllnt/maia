import type { AgentRecord } from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect, Option } from "effect";

import { AgentDefinitionResolver } from "../../../../agent/index.js";
import type { ExecutorKind } from "../../../../harness/conversation/index.js";
import { isVendorExecutor } from "../../../../harness/registry/index.js";
import {
  requireHostAuthorityExecutor,
  requirePermissionForExecutor,
} from "../../../host-authority/index.js";

import {
  LOCAL_USER_ACTOR_ID,
  type SessionRequest,
  type SessionRequestServices,
} from "./contract.js";

export type CreateParameters = Extract<
  SessionRequest,
  { readonly method: "session.create" }
>["parameters"];

const resolveDefinitionSnapshot = (
  services: SessionRequestServices,
  reference: CreateParameters["definitionRef"],
) => {
  if (reference === undefined) return Effect.void;
  if (services.definitions !== undefined) {
    return services.definitions.resolve(reference);
  }
  return Effect.flatMap(AgentDefinitionResolver, (resolver) =>
    resolver.resolve(reference),
  ).pipe(Effect.provide(AgentDefinitionResolver.layer([])));
};

/** The Agent a request names, read once so the executor check and the write see one revision. */
const namedAgent = (
  services: SessionRequestServices,
  agentId: string | undefined,
): Effect.Effect<Option.Option<AgentRecord>> =>
  agentId === undefined
    ? Effect.succeed(Option.none<AgentRecord>())
    : services.database
        .executeAgentsRequest(LOCAL_USER_ACTOR_ID, {
          method: "agents.show",
          parameters: { agentId },
        })
        .pipe(
          Effect.map((result) =>
            result.method === "agents.show"
              ? Option.some(result.agent)
              : Option.none<AgentRecord>(),
          ),
          // Creation itself reports a missing Agent.
          Effect.catch(() => Effect.succeed(Option.none<AgentRecord>())),
        );

/** The vendor an Agent's harness names; Maia's own runtimes launch no executor. */
const agentExecutorKind = (
  agent: Option.Option<AgentRecord>,
): Option.Option<ExecutorKind> =>
  Option.flatMap(agent, ({ spec }) =>
    isVendorExecutor(spec.harness)
      ? Option.some<ExecutorKind>(spec.harness)
      : Option.none<ExecutorKind>(),
  );

/** The vendor a new executor Session runs on; a gateway runs Codex. */
const requestedExecutorKind = (
  services: SessionRequestServices,
  input: {
    readonly agent: Option.Option<AgentRecord>;
    readonly parameters: CreateParameters;
  },
): Effect.Effect<Option.Option<ExecutorKind>> => {
  const { agent, parameters } = input;
  if (parameters.agentId !== undefined)
    return Effect.succeed(agentExecutorKind(agent));
  if (parameters.executor !== undefined)
    return Effect.succeed(Option.some(parameters.executor));
  if (parameters.connectionId === undefined)
    return Effect.succeed(Option.none());
  return services.database.readConnection(parameters.connectionId).pipe(
    Effect.map(({ executor }) =>
      Option.some<ExecutorKind>(
        executor === EXECUTOR_IDS.claudeCode
          ? EXECUTOR_IDS.claudeCode
          : EXECUTOR_IDS.codex,
      ),
    ),
    // Creation itself reports a missing Connection.
    Effect.catch(() => Effect.succeed(Option.none<ExecutorKind>())),
  );
};

const requiredAccess = (parameters: CreateParameters) => {
  if (parameters.hostAuthority === true) return "host";
  return parameters.worktree === undefined ? "read" : "write";
};

/**
 * Creation refuses an executor this Node cannot launch, with the step that
 * fixes it, instead of a Session that fails at start.
 */
const requireUsableExecutor = Effect.fn("Session.requireUsableExecutor")(
  function* (
    services: SessionRequestServices,
    input: {
      readonly agent: Option.Option<AgentRecord>;
      readonly parameters: CreateParameters;
    },
  ) {
    const { executors } = services;
    const kind = yield* requestedExecutorKind(services, input);
    if (Option.isNone(kind)) return;
    if (input.parameters.hostAuthority === true)
      yield* requireHostAuthorityExecutor(kind.value);
    yield* requirePermissionForExecutor(
      kind.value,
      input.parameters.permission,
    );
    if (executors === undefined) return;
    const runtime = yield* executors.runtime(kind.value);
    yield* runtime.requireUsable?.(requiredAccess(input.parameters)) ??
      Effect.void;
  },
);

/** What the create checks before it provisions anything: the Agent, its executor and the definition. */
export const checkedCreation = Effect.fn("Session.checkedCreation")(function* (
  services: SessionRequestServices,
  parameters: CreateParameters,
) {
  const agent = yield* namedAgent(services, parameters.agentId);
  yield* requireUsableExecutor(services, { agent, parameters });
  const definitionSnapshot = yield* resolveDefinitionSnapshot(
    services,
    parameters.definitionRef,
  );
  return {
    ...(Option.isNone(agent)
      ? {}
      : { checkedAgentRevision: agent.value.revision }),
    ...(definitionSnapshot === undefined ? {} : { definitionSnapshot }),
    parameters,
  };
});
