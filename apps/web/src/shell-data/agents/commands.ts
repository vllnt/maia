import { isVendorExecutorId } from "@maiaos/protocol";
import {
  type AgentChange,
  type AgentRecord,
  type AgentsChangeConfirmResult,
  type AgentsChangePreviewResult,
  agentSpecSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type Connection,
  type Fault,
  FAULT_MESSAGES,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { AgentDraft, AgentRequest } from "../../preview-shell/agents";

/** A read before a change, failing with the words a person reads. */
const asFailure = Effect.mapError((fault: Fault): WriteFailure => ({
  text: FAULT_MESSAGES[fault],
}));

/** The Agent as the Node holds it now (`agents.show`): a change binds to that revision, never to a stale list. */
const currentAgent = (agentId: string) =>
  readNode((client, options) => client.showAgent({ agentId }, options)).pipe(
    Effect.map(({ agent }) => agent),
    asFailure,
  );

/** Who confirms (`context.show`): the Node holds the confirming actor accountable for a new Agent. */
const currentActor = readNode((client, options) =>
  client.showCurrentContext({}, options),
).pipe(
  Effect.map(({ actorId }) => actorId),
  asFailure,
);

const revised = (agent: AgentRecord, name: string): AgentChange => ({
  agentId: agent.id,
  expectedRevision: agent.revision,
  kind: "revise",
  spec: { ...agent.spec, name },
});

/**
 * A new Agent's spec from the form, checked against the protocol here so a
 * draft the Node would refuse says why before it leaves the page. No model:
 * a model needs its gateway Connection, which the form does not name.
 */
const specOf = (
  draft: AgentDraft,
  accountableActorId: string,
): Effect.Effect<AgentRecord["spec"], WriteFailure> => {
  const parsed = agentSpecSchema.safeParse({
    accountableActorId,
    ...(draft.effort === undefined ? {} : { effort: draft.effort }),
    harness: draft.executor,
    instruction: draft.instruction.trim(),
    ...(draft.mcpServers === undefined || !isVendorExecutorId(draft.executor)
      ? {}
      : { mcpServers: draft.mcpServers }),
    name: draft.name.trim(),
    placement: "local",
    ...(draft.tools === undefined ? {} : { tools: draft.tools }),
  });
  return parsed.success
    ? Effect.succeed(parsed.data)
    : Effect.fail<WriteFailure>({
        text: "The Node does not take that executor, effort and tool set for an Agent. Pick another.",
      });
};

/** The change a request names, built from the Node's current state. */
const changeOf = (
  request: AgentRequest,
): Effect.Effect<AgentChange, WriteFailure, Connection> => {
  switch (request.kind) {
    case "create":
      return currentActor.pipe(
        Effect.flatMap((accountableActorId) =>
          specOf(request.draft, accountableActorId),
        ),
        Effect.map((spec) => ({
          kind: "create" as const,
          projectId: request.projectId,
          spec,
        })),
      );
    case "disable":
      return Effect.map(currentAgent(request.agentId), (agent) => ({
        agentId: agent.id,
        expectedRevision: agent.revision,
        kind: "disable" as const,
      }));
    case "rename":
      return Effect.map(currentAgent(request.agentId), (agent) =>
        revised(agent, request.name.trim()),
      );
  }
};

/** Asks the Node what a change would do (`agents.change.preview`); nothing changes yet. */
export const previewAgentChange = (request: AgentRequest) =>
  Effect.flatMap(changeOf(request), (change) =>
    writeNode<AgentsChangePreviewResult>((client, { commandId, options }) =>
      client.previewAgentChange({ change, commandId }, options),
    ),
  );

/** Confirms a previewed change under the preview's command ID, so a retry gets the same receipt. */
export const confirmAgentChange = (preview: AgentsChangePreviewResult) =>
  writeNode<AgentsChangeConfirmResult>(
    (client, { commandId, options }) =>
      client.confirmAgentChange(
        {
          change: preview.change,
          commandId,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
        },
        options,
      ),
    preview.commandId,
  );
