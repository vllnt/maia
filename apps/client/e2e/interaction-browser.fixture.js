// Synthetic native adapter. The product renderer never imports this fixture.
/** @typedef {Record<string, unknown>} FixtureParameters */
/** @typedef {{ messageId: string, payload: { method: string, parameters: FixtureParameters } }} FixtureRequest */
const interactionFixtureAt = "2026-09-19T10:00:00.000Z";
const interactionFixtureAfter = "2026-09-19T10:01:00.000Z";
const interactionFixtureDigest = `sha256:${"a".repeat(64)}`;
const interactionFixtureNil = /** @type {null} */ (JSON.parse("null"));
/** @type {{ method: string, parameters: FixtureParameters }[]} */
const interactionFixtureCalls = [];
/** @type {Map<string, FixtureParameters>} */
const interactionFixtureRecords = new Map();
/** @type {Map<string, FixtureParameters>} */
const interactionFixtureReceipts = new Map();
const interactionFixtureWorkspace = {
  createdAt: interactionFixtureAt,
  id: "container_personal",
  name: "Personal",
  revision: "1",
  schemaVersion: "maia.container/v1",
  updatedAt: interactionFixtureAt,
};
const interactionFixtureProject = {
  id: "project_notes",
  name: "Notes",
  revision: "1",
};
const interactionFixtureSession = {
  createdAt: interactionFixtureAt,
  id: "session_notes",
  projectId: interactionFixtureProject.id,
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: interactionFixtureAt,
  workspaceId: "workspace_execution",
  workspaceRevision: "1",
};
const interactionFixtureBase = {
  activationId: interactionFixtureNil,
  answeredAt: interactionFixtureNil,
  answerSchemaDigest: interactionFixtureDigest,
  body: "<script>window.injected = true</script>\nLiteral question, not executable UI.",
  createdAt: interactionFixtureAt,
  expiresAt: interactionFixtureNil,
  lifecycleStatus: "pending",
  origin: { kind: "external-cli" },
  projectId: interactionFixtureProject.id,
  requestingActorId: "actor_01",
  revision: "1",
  schemaVersion: "maia.interaction/v1",
  sessionId: interactionFixtureSession.id,
  wakeDisposition: "record-only",
};
interactionFixtureRecords.set("interaction_choice", {
  ...interactionFixtureBase,
  interactionId: "interaction_choice",
  kind: "selection",
  options: [
    { label: "Progress updates", optionId: "progress" },
    { label: "Decisions only", optionId: "decisions-only" },
  ],
  subject: "Synthetic preference",
});
interactionFixtureRecords.set("interaction_text", {
  ...interactionFixtureBase,
  interactionId: "interaction_text",
  kind: "question",
  subject: "Synthetic text",
});
/** @param {FixtureParameters} record */
const interactionFixtureSafe = (record) => {
  const {
    answer: _answer,
    respondingActorId: _actor,
    responseDigest: _digest,
    ...projection
  } = record;
  return projection;
};
/** @param {FixtureParameters} input */
const interactionFixtureReceipt = (input) => ({
  actorId: "actor_01",
  aggregateRevision: "2",
  commandId: input.commandId,
  createdAt: interactionFixtureAfter,
  eventCursor: "1",
  method: "interaction.respond",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: input.interactionId, type: "interaction" },
  updatedAt: interactionFixtureAfter,
});
/** @param {string} reason */
const interactionFixtureFailure = (reason) =>
  Promise.reject(Object.assign(new Error("Synthetic failure"), { reason }));
/** @param {FixtureParameters} input @param {FixtureParameters} interaction */
const interactionFixtureMutation = (input, interaction) => ({
  actorId: "actor_01",
  commandId: input.commandId,
  delivery: "new",
  expectedRevision: input.expectedRevision,
  inputDigest: interactionFixtureDigest,
  interaction,
  method: "interaction.respond",
  receipt: interactionFixtureReceipt(input),
});
/** @param {FixtureParameters} input */
const interactionFixtureRespond = (input) => {
  const original = interactionFixtureReceipts.get(String(input.commandId));
  if (original !== undefined)
    return Promise.resolve({ ...original, delivery: "duplicate" });
  const record = interactionFixtureRecords.get(String(input.interactionId));
  if (record?.lifecycleStatus !== "pending")
    return interactionFixtureFailure("outcome_unknown");
  const interaction = {
    ...record,
    answer: input.answer,
    answeredAt: interactionFixtureAfter,
    lifecycleStatus: "answered",
    respondingActorId: "actor_01",
    responseDigest: interactionFixtureDigest,
    revision: "2",
  };
  interactionFixtureRecords.set(String(input.interactionId), interaction);
  const response = interactionFixtureMutation(input, interaction);
  interactionFixtureReceipts.set(String(input.commandId), response);
  return Reflect.get(globalThis, "__INTERACTION_MODE__") === "drop"
    ? interactionFixtureFailure("outcome_unknown")
    : Promise.resolve(response);
};
/** @param {string} method @param {FixtureParameters} input */
const interactionFixturePresentation = (method, input) => {
  if (!method.startsWith("presentation.")) return;
  const project =
    /** @type {import("./presentation-fixture").PresentationFixture} */ (
      Reflect.get(globalThis, "__PRESENTATION_FIXTURE__")
    );
  return project(method, input, {
    items:
      method === "presentation.session-list.show"
        ? [
            interactionFixtureSession,
            { ...interactionFixtureSession, id: "session_other" },
          ]
        : [interactionFixtureWorkspace],
    projects: [interactionFixtureProject],
  });
};
/** @param {string} method @param {FixtureParameters} input */
const interactionFixturePortfolio = (method, input) => {
  switch (method) {
    case "container.list":
      return { items: [interactionFixtureWorkspace], method };
    case "container.show":
      return {
        container: interactionFixtureWorkspace,
        method,
        projects: [interactionFixtureProject],
      };
    case "session.list":
      return {
        items: [
          interactionFixtureSession,
          { ...interactionFixtureSession, id: "session_other" },
        ],
        method,
      };
    case "session.show":
      return {
        method,
        session: { ...interactionFixtureSession, id: input.sessionId },
      };
    default:
      return;
  }
};
/** @param {string} method @param {FixtureParameters} input */
const interactionFixtureReads = (method, input) => {
  switch (method) {
    case "interaction.list":
      return {
        items:
          input.sessionId === interactionFixtureSession.id
            ? [...interactionFixtureRecords.values()].map(
                interactionFixtureSafe,
              )
            : [],
        method,
        projectId: input.projectId,
        sessionId: input.sessionId,
      };
    case "interaction.show":
      return {
        interaction: interactionFixtureRecords.get(String(input.interactionId)),
        method,
      };
    default:
      return;
  }
};
/** @param {FixtureRequest} request @param {unknown} result */
const interactionFixtureEnvelope = (request, result) => ({
  correlationId: request.messageId,
  kind: "response",
  messageId: "response_synthetic",
  payload: { ok: true, result },
  protocolVersion: "maia.protocol/v1alpha1",
});
/** @param {FixtureParameters} input @param {"expired-respond" | "stale-respond"} mode */
const interactionFixtureTerminalRecord = (input, mode) => {
  const record = interactionFixtureRecords.get(String(input.interactionId));
  interactionFixtureRecords.set(String(input.interactionId), {
    ...record,
    expiresAt:
      mode === "expired-respond"
        ? "2026-09-19T10:00:30.000Z"
        : interactionFixtureNil,
    lifecycleStatus: mode === "expired-respond" ? "expired" : "cancelled",
    revision: mode === "expired-respond" ? "1" : "2",
  });
};
/** @param {FixtureRequest} request @param {string} code */
const interactionFixtureRejection = (request, code) => ({
  ...interactionFixtureEnvelope(request, {}),
  payload: {
    error: { code, message: "Synthetic known rejection.", retryable: false },
    ok: false,
  },
});
/** @param {FixtureRequest} request */
const interactionFixtureMutationReply = (request) => {
  const mode = /** @type {unknown} */ (
    Reflect.get(globalThis, "__INTERACTION_MODE__")
  );
  if (mode === "deny-respond")
    return interactionFixtureFailure("request_denied");
  if (mode === "expired-respond" || mode === "stale-respond") {
    interactionFixtureTerminalRecord(request.payload.parameters, mode);
    return Promise.resolve(
      interactionFixtureRejection(
        request,
        mode === "expired-respond" ? "interaction_expired" : "storage_conflict",
      ),
    );
  }
  return interactionFixtureRespond(request.payload.parameters).then((result) =>
    interactionFixtureEnvelope(request, result),
  );
};
/** @param {string} command @param {{ envelope?: FixtureRequest }} [parameters] */
const interactionFixtureInvoke = (command, parameters) => {
  if (command === "terminal_cancel") return Promise.resolve(true);
  const request = parameters?.envelope;
  if (command !== "terminal_request" || request === undefined)
    return interactionFixtureFailure("unavailable");
  const { method, parameters: input } = request.payload;
  interactionFixtureCalls.push({ method, parameters: input });
  if (
    method.startsWith("interaction.") &&
    Reflect.get(globalThis, "__INTERACTION_MODE__") === "denied"
  )
    return interactionFixtureFailure("request_denied");
  if (method === "interaction.respond")
    return interactionFixtureMutationReply(request);
  const result =
    interactionFixtureReads(method, input) ??
    interactionFixturePresentation(method, input) ??
    interactionFixturePortfolio(method, input);
  return result === undefined
    ? interactionFixtureFailure("unavailable")
    : Promise.resolve(interactionFixtureEnvelope(request, result));
};
Reflect.set(globalThis, "__INTERACTION_CALLS__", interactionFixtureCalls);
Reflect.set(globalThis, "__TAURI_INTERNALS__", {
  invoke: interactionFixtureInvoke,
});
