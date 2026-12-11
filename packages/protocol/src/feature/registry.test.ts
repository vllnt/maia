import assert from "node:assert/strict";

import { expect, test } from "vitest";

import { PORTFOLIO_FEATURE } from "../container/index.js";
import { operationParametersJsonSchemas } from "../coordinator-tool/index.js";
import {
  AGENT_REQUEST_OPERATION_IDS,
  LOCAL_NODE_REQUEST_METHODS,
  localNodeRequestPayloadSchema,
} from "../local-node/index.js";
import {
  VOICE_ORCHESTRATOR_ASK_AUTHORITY,
  VOICE_ORCHESTRATOR_OPERATION_BINDINGS,
} from "../voice/index.js";

import type {
  MaiaFeatureDescriptor,
  MaiaFeatureOperationDescriptor,
} from "./descriptor/index.js";
import {
  agentExposureOf,
  agentRequestListMatchesRegistry,
  isMaiaFeatureNodeHandlerMethod,
  MAIA_FEATURE_OPERATIONS,
  MAIA_FEATURE_REGISTRY,
  MAIA_FEATURE_REGISTRY_SCHEMA_VERSION,
  VOICE_FEATURE,
  VOICE_FEATURE_SCHEMA_VERSION,
} from "./registry.js";

/**
 * Every feature with a Desktop operation, read from the registry so these
 * tests check each new exposure. Voice stays out: its Desktop operations are
 * not CLI-first and its tool call has no SDK method.
 */
const desktopFeatures: readonly MaiaFeatureDescriptor[] =
  MAIA_FEATURE_REGISTRY.filter(
    ({ id, operations }) =>
      id !== "voice" &&
      operations.some(({ projections }) => projections.desktop !== false),
  );
/**
 * Checks a list against its pin file next to this test: the entries sorted,
 * one per line, so two changes that add different entries touch different
 * lines and merge without a conflict. `pnpm pins:write` rewrites it.
 */
const expectPinned = (entries: readonly string[], file: string) =>
  expect(
    `${entries.toSorted().join("\n")}\n`,
    `src/feature/${file} no longer matches: run 'pnpm pins:write' at the repository root, then review the file's diff.`,
  ).toMatchFileSnapshot(`./${file}`);

/** Their Desktop operations; coordinator reads such as `connection.show` stay off Desktop. */
const desktopOperations: readonly MaiaFeatureOperationDescriptor[] =
  desktopFeatures
    .flatMap((feature) => feature.operations)
    .filter(({ projections }) => projections.desktop !== false);

const operation = (
  method: (typeof MAIA_FEATURE_OPERATIONS)[number]["method"],
) => {
  const found = MAIA_FEATURE_OPERATIONS.find(
    (candidate) => candidate.method === method,
  );
  assert.notEqual(found, undefined);
  return found;
};

test("registers the reviewed feature slices as static compile-time metadata", async () => {
  assert.equal(
    MAIA_FEATURE_REGISTRY_SCHEMA_VERSION,
    "maia.feature-registry/v1",
  );
  assert.equal(VOICE_FEATURE_SCHEMA_VERSION, "maia.feature/voice/v1");
  assert.deepEqual(
    MAIA_FEATURE_REGISTRY.map(({ id }) => id),
    [
      "voice",
      "portfolio",
      "session",
      "receipt",
      "project-workspace",
      "connection",
      "interaction",
      "approval",
      "run",
      "presentation",
      "terminal",
      "discovery",
      "remote-node",
      "node-status",
      "project-guard",
      "port-lease",
      "run-ledger",
      "reference",
      "migration",
      "events",
      "team-workspace",
      "agents",
      "routine",
      "webhooks",
      "reach",
      "pairing",
      "principal",
      "execution",
      "harness-install",
      "harness-installed",
      "runtime",
      "hold",
      "integration-authorization",
      "invocation-context",
      "provider",
      "github",
      "goal",
      "inbox",
      "node-snapshot",
      "node-update",
      "board",
      "skills-sync",
      "secret",
      "session-command",
      "project-page",
      "session-tool",
      "browser",
      "source-control",
      "mcp-servers",
      "editor",
      "trigger",
      "project-links",
    ],
  );
  assert.equal(MAIA_FEATURE_REGISTRY[0], VOICE_FEATURE);
  assert.equal(MAIA_FEATURE_REGISTRY[1], PORTFOLIO_FEATURE);
  assert.deepEqual(
    MAIA_FEATURE_OPERATIONS.map((entry) => entry.method),
    MAIA_FEATURE_REGISTRY.flatMap(({ operations }) =>
      operations.map(({ method }) => method),
    ),
  );
  await expectPinned(
    MAIA_FEATURE_OPERATIONS.map(({ method }) => method),
    "operations.pin.txt",
  );
  assert.equal(
    new Set(MAIA_FEATURE_OPERATIONS.map(({ method }) => method)).size,
    MAIA_FEATURE_OPERATIONS.length,
  );
  assert.equal(
    MAIA_FEATURE_OPERATIONS.every(({ method }) =>
      LOCAL_NODE_REQUEST_METHODS.includes(method),
    ),
    true,
  );
  assert.equal(
    MAIA_FEATURE_REGISTRY.every(
      ({ id, schemaVersion }) => schemaVersion === `maia.feature/${id}/v1`,
    ),
    true,
  );
});

test("requires native confirmation exactly for consequential and destructive risks", () => {
  assert.equal(
    MAIA_FEATURE_OPERATIONS.every(({ policy }) =>
      policy.risk === "consequential" || policy.risk === "destructive"
        ? policy.confirmation === "trusted-client-required"
        : policy.confirmation === "none",
    ),
    true,
  );
  assert.deepEqual(
    MAIA_FEATURE_OPERATIONS.flatMap(({ method, policy }) =>
      policy.confirmation === "none" ? [] : [method],
    ),
    [
      "voice.pi.relay",
      "voice.managed-turn.confirm",
      "container.create.confirm",
      "container.rename.confirm",
      "session.fork.confirm",
      "session.switch.confirm",
      "session.setup.confirm",
      "session.tools.set.confirm",
      "session.git.ship.confirm",
      "session.background.cancel.confirm",
      "turn.send",
      "turn.steer.confirm",
      "turn.queue.edit",
      "session.agent-permission.confirm",
      "session.spawn.confirm",
      "session.spawn-caps.confirm",
      "project.create.confirm",
      "project.instructions.change.confirm",
      "project.knowledge.add.confirm",
      "project.knowledge.remove.confirm",
      "project.rename.confirm",
      "project.archive.confirm",
      "project.restore.confirm",
      "connection.system.confirm",
      "connection.upkeep.confirm",
      "connection.grant.set.confirm",
      "connection.pool.set.confirm",
      "connection.gateway.create",
      "interaction.respond",
      "approval.respond",
      "terminal.create",
      "terminal.input.write",
      "terminal.session.signal",
      "terminal.session.close",
      "terminal.session.delete",
      "terminal.session.restart",
      "session.adopt.confirm",
      "session.detach.confirm",
      "node.remote.install.confirm",
      "node.remote.register.confirm",
      "node.remote.remove.confirm",
      "node.shutdown",
      "project.guard.confirm",
      "run.ledger.task.dispatch",
      "team-workspace.bootstrap.apply",
      "agents.change.confirm",
      "routine.create.confirm",
      "routine.disable.confirm",
      "routine.run.confirm",
      "routine.update.confirm",
      "routine.move.confirm",
      "routine.trigger.create.confirm",
      "webhooks.change.confirm",
      "node.reach.confirm",
      "node.pairing.confirm",
      "node.principal.confirm",
      "execution.command.run",
      "execution.relocation.apply",
      "execution.worktree.remove.apply",
      "harness.install.confirm",
      "harness.update.confirm",
      "hold.place.confirm",
      "hold.release.confirm",
      "integration.remove.claude-code",
      "integration.remove.codex",
      "integration.remove.pi-rpc",
      "integration.apply.claude-code",
      "integration.apply.codex",
      "integration.apply.pi-rpc",
      "integration.apply.maia-agent",
      "integration.remove.maia-agent",
      "integration.apply.pi",
      "integration.remove.pi",
      "integration.apply.antigravity",
      "integration.remove.antigravity",
      "integration.apply.grok-cli",
      "integration.remove.grok-cli",
      "pr.checks.rerun.confirm",
      "pr.merge.confirm",
      "session.pause.confirm",
      "inbox.respond",
      "node.snapshot.restore.confirm",
      "node.update.rollback.confirm",
      "node.update.apply.confirm",
      "board.task.delegate.confirm",
      "skills.sync.confirm",
      "secret.http",
      "secret.set.confirm",
      "session.command.send",
      "session.command.confirm",
      "browser.navigate",
      "browser.act",
      "mcp.servers.change.confirm",
      "project.links.change.confirm",
    ],
  );
});

test("keeps optional projections explicit and fail-closed", () => {
  assert.equal(
    MAIA_FEATURE_OPERATIONS.every(
      ({ policy, projections }) =>
        !policy.releaseQualified &&
        typeof projections.cli === "boolean" &&
        (projections.desktop === "reviewed-renderer-local-node" ||
          !projections.desktop) &&
        !projections.mobile,
    ),
    true,
  );
  const voiceExposures = MAIA_FEATURE_OPERATIONS.flatMap((entry) =>
    entry.projections.voice === false
      ? []
      : [{ method: entry.method, projection: entry.projections.voice }],
  );
  assert.deepEqual(voiceExposures, [
    {
      method: "voice.orchestrator.tool.call",
      projection: {
        bindings: VOICE_ORCHESTRATOR_OPERATION_BINDINGS,
        tool: "maia",
      },
    },
  ]);
  assert.deepEqual(
    voiceExposures[0]?.projection.bindings.map(([action]) => action),
    ["ask", "status"],
  );
});

test("binds the consequential relay to confirmation and receipt recovery", () => {
  const apply = operation(VOICE_ORCHESTRATOR_ASK_AUTHORITY.applyMethod);
  const reconcile = operation(VOICE_ORCHESTRATOR_ASK_AUTHORITY.reconcileMethod);
  assert.deepEqual(apply?.policy, {
    confirmation: VOICE_ORCHESTRATOR_ASK_AUTHORITY.confirmation,
    effectClass: VOICE_ORCHESTRATOR_ASK_AUTHORITY.effectClass,
    idempotency: "command-id",
    ownReceipt: true,
    receipt: "required",
    releaseQualified: false,
    revisionGuard: true,
    risk: "consequential",
  });
  assert.equal(reconcile?.policy.risk, "read");
  assert.equal(reconcile?.policy.receipt, "reconciles");
  assert.deepEqual(apply?.primitives, ["confirmation", "message", "receipt"]);
});

test("derives Node handler membership without reflective dispatch", () => {
  assert.equal(
    MAIA_FEATURE_OPERATIONS.every(({ method, nodeHandler }) =>
      isMaiaFeatureNodeHandlerMethod(nodeHandler, method),
    ),
    true,
  );
  assert.equal(isMaiaFeatureNodeHandlerMethod("voice", "node.status"), false);
});

test("registers only reviewed versioned inputs and no ambient automation", () => {
  assert.deepEqual(VOICE_FEATURE.contributions.routines, []);
  assert.deepEqual(VOICE_FEATURE.contributions.schedules, []);
  assert.deepEqual(VOICE_FEATURE.contributions.rules, [
    {
      id: "voice-orchestrator-system-prompt",
      schemaVersion: "maia.voice-orchestrator-system/v1",
      sha256:
        "sha256:e5030bcce3c0757689cc72399ec1713198c773b1467695a25f7937c7163f0dba",
      source: "packages/protocol/src/voice/orchestrator-system-prompt.ts",
    },
  ]);
  assert.deepEqual(
    VOICE_FEATURE.contributions.skills.map(({ id, schemaVersion }) => ({
      id,
      schemaVersion,
    })),
    [{ id: "maia-orchestration", schemaVersion: "maia.skill/v1" }],
  );
});

test("versions every Desktop feature by its identifier", () => {
  assert.deepEqual(
    desktopFeatures.map(({ id, schemaVersion }) => [id, schemaVersion]),
    desktopFeatures.map(({ id }) => [id, `maia.feature/${id}/v1`]),
  );
  assert.equal(
    desktopFeatures.every(
      ({ contributions }) => Object.values(contributions).flat().length === 0,
    ),
    true,
  );
});

test("projects only CLI-first local-node operations to the reviewed Desktop renderer", async () => {
  await expectPinned(
    desktopOperations.map(({ method }) => method),
    "desktop-operations.pin.txt",
  );
  assert.equal(
    desktopOperations.every(
      ({ policy, projections, sdk }) =>
        projections.desktop === "reviewed-renderer-local-node" &&
        projections.cli &&
        projections.mobile === false &&
        projections.voice === false &&
        sdk !== false &&
        sdk.client === "local-node" &&
        !policy.releaseQualified,
    ),
    true,
  );
});

test("gates exactly the consequential and destructive catalog operations natively", () => {
  assert.equal(
    desktopOperations.every(({ policy }) =>
      policy.risk === "consequential" || policy.risk === "destructive"
        ? policy.confirmation === "trusted-client-required" &&
          policy.receipt === "required"
        : policy.confirmation === "none",
    ),
    true,
  );
  assert.deepEqual(
    desktopOperations.flatMap(({ method, policy }) =>
      policy.confirmation === "none" ? [] : [[method, policy.risk]],
    ),
    [
      ["container.create.confirm", "consequential"],
      ["session.fork.confirm", "consequential"],
      ["session.switch.confirm", "consequential"],
      ["session.git.ship.confirm", "consequential"],
      ["session.background.cancel.confirm", "destructive"],
      ["turn.send", "consequential"],
      ["turn.steer.confirm", "consequential"],
      ["project.create.confirm", "consequential"],
      ["project.instructions.change.confirm", "consequential"],
      ["project.knowledge.remove.confirm", "destructive"],
      ["connection.system.confirm", "consequential"],
      ["connection.upkeep.confirm", "consequential"],
      ["connection.gateway.create", "consequential"],
      ["interaction.respond", "consequential"],
      ["approval.respond", "consequential"],
      ["terminal.create", "consequential"],
      ["terminal.input.write", "consequential"],
      ["terminal.session.signal", "destructive"],
      ["terminal.session.close", "destructive"],
      ["session.adopt.confirm", "consequential"],
      ["agents.change.confirm", "consequential"],
      ["routine.create.confirm", "consequential"],
      ["routine.disable.confirm", "consequential"],
      ["routine.run.confirm", "consequential"],
      ["webhooks.change.confirm", "consequential"],
      ["harness.install.confirm", "consequential"],
      ["harness.update.confirm", "consequential"],
      ["pr.merge.confirm", "consequential"],
      ["inbox.respond", "consequential"],
      ["secret.set.confirm", "consequential"],
      ["session.command.confirm", "consequential"],
      ["project.links.change.confirm", "consequential"],
    ],
  );
  assert.equal(
    desktopOperations
      .filter(({ policy }) => policy.risk === "read")
      .every(
        ({ policy }) =>
          policy.effectClass === "none" &&
          policy.idempotency === "none" &&
          policy.receipt === "none" &&
          !policy.revisionGuard,
      ),
    true,
  );
});

test("omits live terminal methods the Node reports as unavailable", () => {
  const methods = new Set<string>(
    desktopOperations.map(({ method }) => method),
  );
  assert.deepEqual(
    [
      "terminal.controller.renew",
      "terminal.observer.attach",
      "terminal.observer.resync",
    ].filter((method) => methods.has(method)),
    [],
  );
});

test("describes every request method, so a method with no entry fails here by name", () => {
  const described = new Set<string>(
    MAIA_FEATURE_OPERATIONS.map(({ method }) => method),
  );
  assert.deepEqual(
    LOCAL_NODE_REQUEST_METHODS.filter((method) => !described.has(method)),
    [],
  );
});

/**
 * Methods whose parameters are a union: the member tag fails first, so the
 * refusal does not reach the unexpected key. Each member is still exact.
 */
const UNION_PARAMETER_METHODS = [
  "execution.placement.create",
  "execution.placement.show",
  "interaction.create",
  "runtime.probe",
  "terminal.create",
  "trigger.create",
  "voice.orchestrator.context.show",
  "workspace.execution.configure",
];

/** Each request method's refusal of `parameters`, or none when it accepts them. */
const refusalOf = (parameters: unknown) =>
  LOCAL_NODE_REQUEST_METHODS.map((method) => {
    const result = localNodeRequestPayloadSchema.safeParse({
      method,
      parameters,
    });
    return { method, refusal: result.success ? undefined : result.error };
  });

test("refuses an unexpected parameter key and a parameter list for every request method, naming the key", () => {
  const extra = refusalOf({ ["zz_unexpected"]: true });
  assert.deepEqual(
    [...extra, ...refusalOf([])]
      .filter(({ refusal }) => refusal === undefined)
      .map(({ method }) => method),
    [],
  );
  assert.deepEqual(
    extra
      .filter(({ refusal }) => !String(refusal).includes("zz_unexpected"))
      .map(({ method }) => method),
    UNION_PARAMETER_METHODS,
  );
});

test("gives every human-only and unsupported Agent exposure a one-line reason", () => {
  const badReasons = MAIA_FEATURE_OPERATIONS.flatMap(
    ({ method, projections }) => {
      const { agent } = projections;
      if (agent.access === "eligible")
        return Object.keys(agent).length === 1 ? [] : [method];
      return /^\S[^\r\n]{0,118}\S$/u.test(agent.reason) ? [] : [method];
    },
  );
  assert.deepEqual(badReasons, []);
});

test("keeps the static Agent request list equal to the eligible registry entries", () => {
  assert.equal(agentRequestListMatchesRegistry, true);
  assert.deepEqual(
    MAIA_FEATURE_OPERATIONS.filter(
      ({ projections }) => projections.agent.access === "eligible",
    )
      .map(({ method }) => method)
      .toSorted(),
    [...AGENT_REQUEST_OPERATION_IDS],
  );
  assert.throws(
    () => agentExposureOf("no.such.method" as never),
    /no entry for no\.such\.method/u,
  );
});

test("binds an SDK operation to every method except the protocol-only terminal methods", () => {
  assert.deepEqual(
    MAIA_FEATURE_OPERATIONS.filter(({ sdk }) => sdk === false).map(
      ({ method }) => method,
    ),
    [
      "terminal.controller.renew",
      "terminal.mutation.reconcile",
      "terminal.observer.attach",
      "terminal.observer.check",
      "terminal.observer.detach",
      "terminal.observer.resync",
      "terminal.session.delete",
      "terminal.session.restart",
    ],
  );
});

test("keeps access setup changes and every method nobody reviewed for a paired client away from its credential", () => {
  const paired = new Set(
    MAIA_FEATURE_OPERATIONS.filter(({ projections }) => projections.paired).map(
      ({ method }) => method,
    ),
  );
  [
    "board.message.post",
    "board.task.assign",
    "board.task.claim",
    "board.task.list",
    "board.task.needs.replace",
    "board.task.plan",
    "board.task.promote",
    "board.thread.show",
    "context.show",
    "inbox.list",
    "inbox.show",
    "node.pairing.show",
    "node.reach.show",
    "node.status",
    "session.list",
    "turn.cancel",
    "workspace.context.show",
  ].forEach((method) => {
    assert.equal(paired.has(method as never), true, method);
  });
  [
    "node.pairing.confirm",
    "node.pairing.preview",
    "node.pairing.redeem",
    "node.principal.confirm",
    "node.principal.preview",
    "node.principal.show",
    "node.reach.confirm",
    "node.reach.preview",
    "node.shutdown",
    "execution.command.run",
    // WEB-R1a (#538): reads a paired client does not get. A file read returns
    // file contents; a probe launches the harness; a plan stores a record for
    // `integration.apply`, which no paired credential reaches; the Node runs a
    // knowledge search for a Session's own credential alone.
    "execution.file.read",
    "hold.place.confirm",
    "integration.plan.claude-code",
    "integration.plan.codex",
    "integration.plan.pi-rpc",
    "project.knowledge.search",
    "runtime.probe",
  ].forEach((method) => {
    assert.equal(paired.has(method as never), false, method);
  });
});

// D-340: the three exposure rules below are registry fields; these tests keep
// each field true to the request schemas, so a new operation cannot miss one.

/** Every property name a request's parameters hold, nested ones included. */
const propertyNames = (schema: unknown): readonly string[] => {
  if (typeof schema !== "object" || schema === null) return [];
  const own =
    "properties" in schema &&
    typeof schema.properties === "object" &&
    schema.properties !== null
      ? Object.keys(schema.properties)
      : [];
  return [...own, ...Object.values(schema).flatMap(propertyNames)];
};

/** A field name that holds a secret value, as the Node's log sanitizer reads one. */
const SECRET_FIELD =
  /(?:api[-_]?key|authorization|bearer|client[-_]?secret|cookie|credential|password|private[-_]?key|secret|token)/iu;
/** Secret-looking fields that carry no stored secret, each with its reason. */
const NOT_A_SECRET_VALUE: Readonly<Record<string, string>> = {
  // A vendor page's one-time sign-in code: useless without the verifier inside the Node's own CLI
  // process, and stored nowhere. A paired operator must send it; its name keeps it out of telemetry.
  authorizationCode: "one-time sign-in code",
  // A board claim's lease token: the claim result hands it to the same caller over the same transport.
  claimToken: "lease token",
};
const parameterSchemas = operationParametersJsonSchemas();

/** The top-level parameters of a request that name a Session or a turn. */
const sessionParameters = (method: string) =>
  Object.keys(
    (parameterSchemas[method]?.properties ?? {}) as Readonly<
      Record<string, unknown>
    >,
  ).filter((name) => /^(?:session|turn)Id$/u.test(name));

test("serves every request that carries a secret value on loopback alone", () => {
  const carrying = MAIA_FEATURE_OPERATIONS.filter(({ method }) =>
    propertyNames(parameterSchemas[method]).some(
      (name) =>
        SECRET_FIELD.test(name) &&
        // `apiKeyEnv`, `secretEnv`: a Node environment variable's name, never its value.
        !name.endsWith("Env") &&
        NOT_A_SECRET_VALUE[name] === undefined,
    ),
  );
  assert.deepEqual(
    carrying
      .filter(
        (entry: MaiaFeatureOperationDescriptor) =>
          entry.projections.loopbackOnly !== true,
      )
      .map(({ method }) => method),
    [],
  );
  assert.deepEqual(carrying.map(({ method }) => method).toSorted(), [
    "connection.gateway.create",
    "connection.github.create",
    "routine.trigger.create.confirm",
    "secret.set.confirm",
  ]);
});

test("pins the exact set of methods the private-network listener never serves", () => {
  assert.deepEqual(
    MAIA_FEATURE_OPERATIONS.filter(
      (entry: MaiaFeatureOperationDescriptor) =>
        entry.projections.loopbackOnly === true,
    )
      .map(({ method }) => method)
      .toSorted(),
    [
      "connection.gateway.create",
      "connection.github.create",
      "editor.list",
      "editor.open",
      "mcp.servers.change.confirm",
      "mcp.servers.change.preview",
      "node.pairing.confirm",
      "node.pairing.preview",
      "node.pairing.show",
      "node.principal.confirm",
      "node.principal.preview",
      "node.principal.show",
      "node.reach.confirm",
      "node.reach.preview",
      "routine.trigger.create.confirm",
      "secret.set.confirm",
      "secret.set.preview",
      "session.tools.set.confirm",
      "session.tools.set.preview",
    ],
  );
});

test("names the Session each coordinator tool that changes one targets", () => {
  const coordinatorTools = MAIA_FEATURE_OPERATIONS.flatMap(
    (entry: MaiaFeatureOperationDescriptor) =>
      entry.projections.coordinator === false
        ? []
        : [{ entry, tool: entry.projections.coordinator }],
  );
  // A tool that is not a read and takes a Session or turn names it.
  assert.deepEqual(
    coordinatorTools
      .filter(
        ({ entry, tool }) =>
          entry.policy.risk !== "read" &&
          sessionParameters(entry.method).length > 0 &&
          tool.target === undefined,
      )
      .map(({ entry }) => entry.method),
    [],
  );
  // A target names a parameter its request has.
  assert.deepEqual(
    coordinatorTools
      .filter(
        ({ entry, tool }) =>
          tool.target !== undefined &&
          !sessionParameters(entry.method).includes(tool.target),
      )
      .map(({ entry }) => entry.method),
    [],
  );
  assert.deepEqual(
    coordinatorTools
      .filter(({ tool }) => tool.target !== undefined)
      .map(({ entry, tool }) => `${entry.method} ${tool.target ?? ""}`)
      .toSorted(),
    [
      "browser.act sessionId",
      "browser.close sessionId",
      "browser.navigate sessionId",
      "browser.open sessionId",
      "browser.screenshot sessionId",
      "port.lease.acquire sessionId",
      "run.ledger.task.dispatch sessionId",
      "run.ledger.task.settle sessionId",
      "session.archive sessionId",
      "session.command.send sessionId",
      "session.rename sessionId",
      "session.resume sessionId",
      "session.settings.set sessionId",
      "session.start sessionId",
      "session.stop sessionId",
      "turn.cancel turnId",
      "turn.interrupt turnId",
      "turn.queue.promote turnId",
      "turn.send sessionId",
    ],
  );
});

test("pins the exact set of paired reads a reader credential may not call", () => {
  // A reader credential may be a bot's (D-355): a read about the host beyond
  // the Node's own records stays with the operator role.
  const operatorOnly = MAIA_FEATURE_OPERATIONS.filter(
    (entry: MaiaFeatureOperationDescriptor) =>
      entry.projections.operatorOnly === true,
  );
  assert.deepEqual(operatorOnly.map(({ method }) => method).toSorted(), [
    "editor.list",
    "migration.plan.check",
    "pr.checks.log.read",
    "project.discover",
    "project.links.list",
  ]);
  operatorOnly.forEach(({ method, policy, projections }) => {
    assert.equal(projections.paired, true, method);
    assert.equal(policy.risk, "read", method);
  });
});

test("pins the exact set of methods a paired client's credential may call", () => {
  // Every method flagged `paired: true`, sorted. A flip in either direction
  // changes who may call a method with a paired credential: review it, then
  // update this list in the same change.
  assert.deepEqual(
    MAIA_FEATURE_OPERATIONS.filter(({ projections }) => projections.paired)
      .map(({ method }) => method)
      .toSorted(),
    [
      "agents.change.confirm",
      "agents.change.preview",
      "agents.detect",
      "agents.list",
      "agents.show",
      "approval.list",
      "approval.respond",
      "approval.show",
      "board.message.post",
      "board.message.reply",
      "board.path.read",
      "board.task.assign",
      "board.task.cancel",
      "board.task.claim",
      "board.task.complete",
      "board.task.create",
      "board.task.delegate.confirm",
      "board.task.delegate.preview",
      "board.task.fail",
      "board.task.list",
      "board.task.needs.replace",
      "board.task.plan",
      "board.task.promote",
      "board.task.release",
      "board.task.renew",
      "board.task.reopen",
      "board.task.show",
      "board.task.update",
      "board.thread.show",
      "browser.act",
      "browser.close",
      "browser.navigate",
      "browser.open",
      "browser.screenshot",
      "browser.snapshot",
      "connection.create",
      "connection.detect",
      "connection.executors.list",
      "connection.executors.show",
      "connection.gateway.create",
      "connection.github.create",
      "connection.github.revoke",
      "connection.github.show",
      "connection.grant.list",
      "connection.grant.set.confirm",
      "connection.grant.set.preview",
      "connection.list",
      "connection.login.complete",
      "connection.login.start",
      "connection.models.list",
      "connection.pool.list",
      "connection.pool.set.confirm",
      "connection.pool.set.preview",
      "connection.show",
      "connection.system.confirm",
      "connection.system.preview",
      "connection.upkeep.confirm",
      "connection.upkeep.preview",
      "connection.upkeep.refresh",
      "connection.usage.show",
      "container.index.list",
      "container.list",
      "container.show",
      "context.show",
      "discovery.sessions.list",
      "editor.list",
      "editor.open",
      "events.read",
      "execution.catalog.get",
      "execution.checkpoint.show",
      "execution.placement.show",
      "execution.relocation.show",
      "execution.worktree.status",
      "goal.clear",
      "goal.list",
      "goal.mark",
      "goal.set",
      "goal.show",
      "goal.transition",
      "goal.update",
      "harness.install.confirm",
      "harness.install.preview",
      "harness.installed.list",
      "harness.update.confirm",
      "harness.update.preview",
      "hold.list",
      "inbox.list",
      "inbox.respond",
      "inbox.settle",
      "inbox.show",
      "inbox.snooze",
      "integration.status.antigravity",
      "integration.status.claude-code",
      "integration.status.codex",
      "integration.status.grok-cli",
      "integration.status.maia-agent",
      "integration.status.pi",
      "integration.status.pi-rpc",
      "interaction.cancel",
      "interaction.list",
      "interaction.respond",
      "interaction.show",
      "mcp.servers.list",
      "migration.plan.check",
      "node.pairing.show",
      "node.reach.show",
      "node.remote.list",
      "node.status",
      "node.update.apply.confirm",
      "node.update.apply.preview",
      "node.update.check",
      "node.update.pause",
      "node.update.policy.get",
      "node.update.policy.set",
      "node.update.resume",
      "node.update.rollback.confirm",
      "node.update.rollback.preview",
      "node.update.show",
      "node.update.status",
      "port.lease.acquire",
      "port.lease.list",
      "port.lease.release",
      "port.lease.renew",
      "pr.checks.log.read",
      "pr.checks.rerun.confirm",
      "pr.checks.rerun.preview",
      "pr.link",
      "pr.merge.confirm",
      "pr.merge.preview",
      "pr.status",
      "pr.unlink",
      "pr.watch",
      "presentation.catalog.show",
      "presentation.project-list.show",
      "presentation.session-list.show",
      "presentation.workspace-directory.show",
      "project.context.list",
      "project.context.show",
      "project.create.confirm",
      "project.create.preview",
      "project.discover",
      "project.guard.show",
      "project.instructions.change.confirm",
      "project.instructions.change.preview",
      "project.instructions.show",
      "project.knowledge.add.chunk",
      "project.knowledge.add.commit",
      "project.knowledge.add.confirm",
      "project.knowledge.add.preview",
      "project.knowledge.list",
      "project.knowledge.remove.confirm",
      "project.knowledge.remove.preview",
      "project.links.change.confirm",
      "project.links.change.preview",
      "project.links.list",
      "project.list",
      "project.page.archive",
      "project.page.create",
      "project.page.history",
      "project.page.list",
      "project.page.move",
      "project.page.patch",
      "project.page.restore",
      "project.page.show",
      "project.register",
      "project.show",
      "provider.pool.list",
      "receipt.get",
      "receipt.list",
      "reference.resolve",
      "routine.create.confirm",
      "routine.create.preview",
      "routine.disable.confirm",
      "routine.disable.preview",
      "routine.list",
      "routine.move.confirm",
      "routine.move.preview",
      "routine.pause",
      "routine.resume",
      "routine.run.confirm",
      "routine.run.preview",
      "routine.runs",
      "routine.show",
      "routine.trigger.create.confirm",
      "routine.trigger.create.preview",
      "routine.trigger.disable",
      "routine.trigger.list",
      "routine.update.confirm",
      "routine.update.preview",
      "run.dispatch.show",
      "run.ledger.create",
      "run.ledger.list",
      "run.ledger.task.dispatch",
      "run.ledger.task.list",
      "run.ledger.task.settle",
      "run.ledger.task.show",
      "run.list",
      "run.show",
      "run.task.list",
      "run.task.show",
      "session.adopt.confirm",
      "session.adopt.preview",
      "session.archive",
      "session.background.cancel.confirm",
      "session.background.cancel.preview",
      "session.background.list",
      "session.command.confirm",
      "session.command.list",
      "session.command.preview",
      "session.create",
      "session.defaults.show",
      "session.diff",
      "session.events.list",
      "session.fork.confirm",
      "session.fork.preview",
      "session.git.ship.confirm",
      "session.git.ship.preview",
      "session.git.status",
      "session.history.read",
      "session.history.search",
      "session.list",
      "session.observe",
      "session.pause.confirm",
      "session.pause.preview",
      "session.pin",
      "session.placement.show",
      "session.read.mark",
      "session.rename",
      "session.resume",
      "session.search",
      "session.settings.set",
      "session.show",
      "session.snooze.clear",
      "session.snooze.set",
      "session.spawn-caps.show",
      "session.spawn.confirm",
      "session.spawn.preview",
      "session.spawn.record",
      "session.start",
      "session.stop",
      "session.switch.confirm",
      "session.switch.preview",
      "session.unarchive",
      "session.usage-limit.set",
      "session.wait",
      "skills.sync.confirm",
      "skills.sync.preview",
      "skills.sync.show",
      "source-control.repositories.list",
      "source-control.status",
      "team-workspace.bootstrap.apply",
      "team-workspace.bootstrap.preview",
      "terminal.controller.acquire",
      "terminal.controller.release",
      "terminal.controller.request",
      "terminal.controller.request.show",
      "terminal.create",
      "terminal.events.list",
      "terminal.input.write",
      "terminal.list",
      "terminal.read",
      "terminal.screen",
      "terminal.session.close",
      "terminal.session.resize",
      "terminal.session.signal",
      "terminal.show",
      "terminal.wait",
      "trigger.cancel",
      "trigger.create",
      "trigger.list",
      "trigger.show",
      "turn.attachment.policy",
      "turn.attachment.read",
      "turn.cancel",
      "turn.interrupt",
      "turn.queue.edit",
      "turn.queue.list",
      "turn.queue.promote",
      "turn.send",
      "turn.show",
      "turn.steer.confirm",
      "turn.steer.preview",
      "turn.wait",
      "voice.managed-turn.confirm",
      "voice.managed-turn.preview",
      "voice.orchestrator.context.show",
      "voice.orchestrator.tool.call",
      "voice.pi.relay",
      "voice.pi.relay.preview",
      "voice.pi.relay.reconcile",
      "webhooks.change.confirm",
      "webhooks.change.preview",
      "webhooks.deliveries",
      "webhooks.list",
      "workspace.branches.list",
      "workspace.code-host.access.show",
      "workspace.code-host.issues.list",
      "workspace.code-host.pull-requests.list",
      "workspace.code-host.show",
      "workspace.context.show",
      "workspace.execution.show",
      "workspace.list",
      "workspace.select",
      "workspace.show",
    ],
  );
});
