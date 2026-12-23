import {
  type AgentChange,
  type AgentRecord,
  type AgentsChangeConfirmResult,
  type AgentsChangePreviewResult,
  type AgentSpec,
  EXECUTOR_IDS,
} from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";

import type { CommandCall } from "../../../../command/index.js";
import {
  agentId,
  makeAgent,
  PROJECT,
} from "../../../../testing/fixture-node.js";
import {
  type PersonaForm,
  personaOf,
  type PersonaTarget,
  validatePersona,
} from "../persona-draft/index.js";
import { PersonaView, type PersonaViewProps } from "../persona-form.js";

export const ACTOR = "actor_local_user";
const AT = "2026-10-02T12:00:00.000Z";
const LATER = "2026-10-02T12:05:00.000Z";
export const DIGEST = `sha256:${"c".repeat(64)}`;
export const PROOF = "q".repeat(43);

export const CREATE: PersonaTarget = { kind: "create", projectId: PROJECT };
export const AGENT = makeAgent(1);
const REVISE: PersonaTarget = { agent: AGENT, kind: "revise" };

export const FORM: PersonaForm = {
  harness: EXECUTOR_IDS.codex,
  instruction: "Review pull requests.",
  name: "Reviewer",
};

export const CALL: CommandCall = {
  commandId: "command_test",
  options: { messageId: "panel_test", signal: new AbortController().signal },
};

export const noop = (): void => undefined;

const changeOf = (form: PersonaForm, target: PersonaTarget): AgentChange => {
  const result = validatePersona(form, { actorId: ACTOR, target });
  if (!result.ok) throw new Error("The form should validate.");
  return result.change;
};

/** The Node verifies that a confirmed Agent carries the spec of the change. */
const specOf = (change: AgentChange): AgentSpec => {
  if (change.kind === "disable") throw new Error("Expected a spec.");
  return change.spec;
};

const previewOf = (
  change: AgentChange,
  current?: AgentRecord,
): AgentsChangePreviewResult => ({
  actorId: ACTOR,
  agentId: current?.id ?? agentId(9),
  change,
  commandId: CALL.commandId,
  ...(current === undefined ? {} : { current }),
  expiresAt: "2026-10-02T12:00:30.000Z",
  inputDigest: DIGEST,
  issuedAt: AT,
  method: "agents.change.preview",
  proof: PROOF,
});

/** What the Node answers a confirmation with: the Agent as saved and the receipt that binds it. */
const confirmedOf = (
  agent: AgentRecord,
  kind: "create" | "revise",
): AgentsChangeConfirmResult => ({
  actorId: ACTOR,
  agent,
  commandId: CALL.commandId,
  delivery: "new",
  inputDigest: DIGEST,
  kind,
  method: "agents.change.confirm",
  receipt: {
    actorId: ACTOR,
    aggregateRevision: agent.revision,
    commandId: CALL.commandId,
    createdAt: agent.updatedAt,
    eventCursor: "3",
    method: "agents.change.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: agent.id, type: "agent" },
    updatedAt: agent.updatedAt,
  },
});

export const CREATE_CHANGE = changeOf(FORM, CREATE);
export const CREATE_PREVIEW = previewOf(CREATE_CHANGE);
export const CREATED = confirmedOf(
  { ...makeAgent(9), spec: specOf(CREATE_CHANGE) },
  "create",
);

export const REVISE_CHANGE = changeOf(
  { ...personaOf(AGENT.spec), harness: EXECUTOR_IDS.codex, name: "Senior" },
  REVISE,
);
export const REVISE_PREVIEW = previewOf(REVISE_CHANGE, AGENT);
export const REVISED = confirmedOf(
  { ...AGENT, revision: "2", spec: specOf(REVISE_CHANGE), updatedAt: LATER },
  "revise",
);

export const view = (overrides: Partial<PersonaViewProps> = {}): string =>
  renderToStaticMarkup(
    <PersonaView
      errors={{}}
      form={FORM}
      mode="create"
      onBack={noop}
      onChange={noop}
      onClose={noop}
      onConfirm={noop}
      onPreview={noop}
      onRetry={noop}
      state={{ status: "idle" }}
      {...overrides}
    />,
  );

/** The attributes of the button with this name, or undefined when there is none. */
export const buttonOf = (html: string, name: string): string | undefined =>
  new RegExp(`<button([^>]*)>${name}</button>`, "u").exec(html)?.[1];

export const status = (html: string): string =>
  (/<p aria-live="polite"[^>]*>([^<]*)<\/p>/u.exec(html)?.[1] ?? "").replaceAll(
    "&#x27;",
    "'",
  );

export type State = PersonaViewProps["state"];

type Failed = Extract<State, { readonly status: "failed" }>;

export const failure = (
  stage: "confirm" | "preview",
  reason: "conflict" | "denied" | "offline" | "unavailable",
): Failed => ({ reason, stage, status: "failed" });

/** A refusal the Node gave with its own code, as the command classes it. */
export const refusal = (
  reason: "invalid" | "unknown",
  code: string,
): Failed => ({
  code,
  reason,
  stage: "preview",
  status: "failed",
});

export const UNANSWERED_CONFIRM = failure("confirm", "offline");

export const CONTEXT = {
  actorId: ACTOR,
  allowedActions: [],
  attachmentUsed: false,
  contextRevision: "1",
  method: "context.show",
  principal: { id: "client_local", kind: "client" },
  schemaVersion: "maia.invocation-context/v1",
} as const;
