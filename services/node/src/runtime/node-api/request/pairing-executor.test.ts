import {
  type LocalNodeRequestEnvelope,
  type LocalNodeRequestPayload,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { resolvePairedPersonContext } from "../../../invocation-context/index.js";
import { makeNodeRuntimeError } from "../../errors/index.js";

import { successResponse } from "./answer-status/index.js";
import {
  callerAdmits,
  type CallerGate,
  CallerOperations,
  OPERATOR_CALLER,
} from "./caller-operations.js";
import {
  addsPrivateWebhook,
  makePairingCredentialRequestExecutor,
  type PairingSecretPrincipal,
} from "./pairing-executor.js";

const envelope = (
  payload: LocalNodeRequestPayload,
): LocalNodeRequestEnvelope => ({
  kind: "request",
  messageId: "request_01",
  payload,
  protocolVersion: "maia.protocol/v1alpha1",
});

const status = envelope({ method: "node.status", parameters: {} });
const read = envelope({ method: "workspace.context.show", parameters: {} });
const write = envelope({
  method: "turn.cancel",
  parameters: {
    commandId: "command_01",
    expectedRevision: "1",
    turnId: "turn_01",
  },
});
const shutdown = envelope({ method: "node.shutdown", parameters: {} });
const INBOX_ITEM = `inbox_${"a".repeat(32)}`;
/** The person's own row changes a browser makes: Done, Snooze, a Session's pin, read mark and snooze. */
const rowChanges = [
  envelope({
    method: "inbox.settle",
    parameters: {
      commandId: "command_01",
      expectedRevision: "1",
      itemId: INBOX_ITEM,
    },
  }),
  envelope({
    method: "inbox.snooze",
    parameters: {
      commandId: "command_01",
      expectedRevision: "1",
      itemId: INBOX_ITEM,
      until: "2027-02-18T09:00:00.000Z",
    },
  }),
  envelope({
    method: "session.pin",
    parameters: {
      commandId: "command_01",
      expectedRevision: "1",
      pinned: true,
      sessionId: "session_01",
    },
  }),
  envelope({
    method: "session.unarchive",
    parameters: {
      commandId: "command_01",
      expectedRevision: "1",
      sessionId: "session_01",
    },
  }),
  envelope({
    method: "session.read.mark",
    parameters: { commandId: "command_01", sessionId: "session_01" },
  }),
  envelope({
    method: "session.snooze.set",
    parameters: {
      commandId: "command_01",
      sessionId: "session_01",
      until: "2027-02-18T09:00:00.000Z",
    },
  }),
  envelope({
    method: "session.snooze.clear",
    parameters: { commandId: "command_01", sessionId: "session_01" },
  }),
];
const redeem = envelope({
  method: "node.pairing.redeem",
  parameters: { clientId: "laptop", commandId: "command_02" },
});
const accessSetup = [
  envelope({
    method: "node.pairing.preview",
    parameters: {
      change: { kind: "create", role: "reader" },
      commandId: "command_04",
    },
  }),
  envelope({
    method: "node.reach.preview",
    parameters: { change: {}, commandId: "command_05" },
  }),
];
const contextShow = envelope({ method: "context.show", parameters: {} });

// WEB-R1a (#538): the reads a panel session gained, and the reads kept from
// every paired credential.
const BROWSER_READS: readonly LocalNodeRequestPayload[] = [
  { method: "context.show", parameters: {} },
  { method: "execution.catalog.get", parameters: {} },
  {
    method: "execution.checkpoint.show",
    parameters: { checkpointId: "checkpoint_01" },
  },
  {
    method: "execution.placement.show",
    parameters: { kind: "session", ownerId: "session_01" },
  },
  {
    method: "execution.relocation.show",
    parameters: { relocationId: "relocation_01" },
  },
  {
    method: "execution.worktree.status",
    parameters: { workspaceId: "workspace_01" },
  },
  { method: "harness.installed.list", parameters: {} },
  { method: "hold.list", parameters: { limit: 10 } },
  { method: "inbox.list", parameters: { limit: 10 } },
  { method: "inbox.show", parameters: { itemId: `inbox_${"0".repeat(32)}` } },
  {
    method: "integration.status.claude-code",
    parameters: { integration: "claude-code" },
  },
  { method: "integration.status.codex", parameters: { integration: "codex" } },
  {
    method: "integration.status.pi-rpc",
    parameters: { integration: "pi-rpc" },
  },
  { method: "node.pairing.show", parameters: {} },
  { method: "node.reach.show", parameters: {} },
  {
    method: "project.context.list",
    parameters: { limit: 10, projectId: "project_01" },
  },
  { method: "project.context.show", parameters: { noteId: "note_01" } },
  { method: "provider.pool.list", parameters: {} },
  { method: "session.git.status", parameters: { sessionId: "session_01" } },
  {
    method: "workspace.branches.list",
    parameters: { limit: 10, workspaceId: "workspace_01" },
  },
  {
    method: "workspace.code-host.show",
    parameters: { workspaceId: "workspace_01" },
  },
  {
    method: "workspace.execution.show",
    parameters: { workspaceId: "workspace_01" },
  },
];
const NOT_BROWSER_READS: readonly LocalNodeRequestPayload[] = [
  {
    method: "execution.file.read",
    parameters: {
      commandId: "command_06",
      expectedRevision: "1",
      instanceId: "instance_01",
      relativePath: "notes.md",
    },
  },
  {
    method: "integration.plan.claude-code",
    parameters: { integration: "claude-code" },
  },
  { method: "integration.plan.codex", parameters: { integration: "codex" } },
  { method: "integration.plan.pi-rpc", parameters: { integration: "pi-rpc" } },
  { method: "project.knowledge.search", parameters: { query: "plan" } },
  { method: "runtime.probe", parameters: { runtime: "codex" } },
];

const PERSON = resolvePairedPersonContext("Ada");
const secretSetting = [
  envelope({
    method: "secret.set.preview",
    parameters: { name: "deploy_key" },
  }),
  envelope({
    method: "secret.set.confirm",
    parameters: {
      commandId: "command_03",
      expectedRevision: "0",
      expiresAt: "2026-11-24T10:05:00.000Z",
      inputDigest: `sha256:${"a".repeat(64)}`,
      name: "deploy_key",
      secretValue: "fake-value-not-real",
    },
  }),
];

/** A gateway add that names its key's variable or carries the key itself, at a loopback base URL by default. */
const gatewayCreate = (
  key: { apiKey: string } | { apiKeyEnv: string },
  baseUrl = "http://127.0.0.1:8080",
) =>
  envelope({
    method: "connection.gateway.create",
    parameters: {
      baseUrl,
      commandId: "command_gateway",
      name: "gateway-1",
      ...key,
    },
  });

const reader: PairingSecretPrincipal = {
  clientId: "laptop",
  kind: "credential",
  pairingId: "pairing_01",
  role: "reader",
};
const operator: PairingSecretPrincipal = { ...reader, role: "operator" };
const code: PairingSecretPrincipal = { kind: "code", pairingId: "pairing_01" };

// Any valid result stands in for what the operator's own executor answers.
const delegated = {
  response: successResponse(
    { accepted: true, method: "node.shutdown" },
    "request_01",
  ),
  stop: false,
};

/** Counts what reaches each seam, so a refusal shows nothing ran. */
const fixture = (principal: "refuse" | PairingSecretPrincipal) => {
  const calls = { delegate: [] as string[], redeem: [] as string[] };
  const execute = makePairingCredentialRequestExecutor({
    delegate: (request) => {
      calls.delegate.push(request.payload.method);
      return Effect.succeed(delegated);
    },
    person: PERSON,
    redeem: (input) => {
      calls.redeem.push(`${input.pairingId}:${input.clientId}`);
      return Effect.succeed({
        clientId: input.clientId,
        credential: "c".repeat(43),
        expiresAt: "2027-02-17T10:00:00.000Z",
        pairingId: input.pairingId,
        receiptId: "receipt_01",
        replayed: false,
        role: "reader",
      });
    },
    resolve: () =>
      principal === "refuse"
        ? Effect.fail(
            makeNodeRuntimeError(
              "authentication_failed",
              "The pairing credential was revoked.",
            ),
          )
        : Effect.succeed(principal),
  });
  const run = (request: LocalNodeRequestEnvelope) =>
    Effect.runPromise(execute(request, "s".repeat(43)));
  const refused = (request: LocalNodeRequestEnvelope) =>
    Effect.runPromise(Effect.flip(execute(request, "s".repeat(43))));
  return { calls, refused, run };
};

/**
 * What `maia session move` sends the Node at each end: the reads both
 * Nodes answer, then the target's create, start and first turn and the
 * source's archive. `--no-start` instead records the seed as a Project
 * context note, which no pairing role may do, so the CLI refuses it toward a
 * paired Node; the CLI's move test fakes paired Nodes with these same lists.
 */
const MOVE_READS = [
  "receipt.get",
  "session.defaults.show",
  "session.show",
  "turn.show",
  "turn.wait",
  "workspace.list",
  "workspace.show",
] as const;
const MOVE_WRITES = [
  "session.archive",
  "session.create",
  "session.start",
  "turn.send",
] as const;
const methodOnly = (method: string) =>
  envelope({ method, parameters: {} } as LocalNodeRequestPayload);

const webhookSpec = (allowPrivate: boolean, url: string) => ({
  allowPrivate,
  events: ["session.idle"],
  filters: [],
  secretEnv: "MAIA_WEBHOOK_SECRET_BUILDS",
  url,
});
const webhookChange = (kind: "remove" | "test") =>
  envelope({
    method: "webhooks.change.preview",
    parameters: {
      change: {
        expectedRevision: "1",
        kind,
        webhookId: `hook_${"b".repeat(32)}`,
      },
      commandId: "command_hook",
    },
  });

describe("pairing credential request executor", () => {
  it("lets an operator run every step of a Session move, a reader its reads alone, and neither record the seed note", async () => {
    const operatorRun = fixture(operator);
    await Promise.all(
      [...MOVE_READS, ...MOVE_WRITES].map((method) =>
        operatorRun.run(methodOnly(method)),
      ),
    );
    expect(operatorRun.calls.delegate).toEqual([...MOVE_READS, ...MOVE_WRITES]);
    const readerRun = fixture(reader);
    await Promise.all(
      MOVE_READS.map((method) => readerRun.run(methodOnly(method))),
    );
    const writes = await Promise.all(
      MOVE_WRITES.map((method) => readerRun.refused(methodOnly(method))),
    );
    writes.forEach((error) => {
      expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
    });
    expect(readerRun.calls.delegate).toEqual([...MOVE_READS]);
    await operatorRun.run(methodOnly("terminal.wait"));
    await readerRun.run(methodOnly("terminal.wait"));
    expect(operatorRun.calls.delegate.at(-1)).toBe("terminal.wait");
    expect(readerRun.calls.delegate.at(-1)).toBe("terminal.wait");
    const notes = [operator, reader].map(async (principal) => {
      const { calls, refused } = fixture(principal);
      const denied = await refused(methodOnly("project.context.record"));
      expect(denied.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
      expect(calls.delegate).toEqual([]);
    });
    await Promise.all(notes);
  });

  it("lets an operator add a vendor account and sign it in with a pasted code, and refuses each to a reader", async () => {
    const SIGN_IN = [
      "connection.create",
      "connection.login.start",
      "connection.login.complete",
    ] as const;
    const operatorRun = fixture(operator);
    await Promise.all(
      SIGN_IN.map((method) => operatorRun.run(methodOnly(method))),
    );
    expect(operatorRun.calls.delegate).toEqual([...SIGN_IN]);
    const readerRun = fixture(reader);
    const errors = await Promise.all(
      SIGN_IN.map((method) => readerRun.refused(methodOnly(method))),
    );
    errors.forEach((error) => {
      expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
    });
    expect(readerRun.calls.delegate).toEqual([]);
  });

  it("redeems the pairing a code names and runs nothing else", async () => {
    const { calls, run } = fixture(code);
    const outcome = await run(redeem);
    expect(calls).toEqual({ delegate: [], redeem: ["pairing_01:laptop"] });
    expect(outcome.response.payload).toMatchObject({
      ok: true,
      result: { credential: "c".repeat(43), method: "node.pairing.redeem" },
    });
  });

  it("refuses a code for every other operation before any handler", async () => {
    const { calls, refused } = fixture(code);
    const errors = await Promise.all([status, read, write].map(refused));
    errors.forEach((error) => {
      expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
    });
    expect(calls).toEqual({ delegate: [], redeem: [] });
  });

  it("lets a reader run reads and refuses its writes", async () => {
    const { calls, refused, run } = fixture(reader);
    await run(status);
    await run(read);
    const denied = await refused(write);
    expect(denied.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
    expect(denied.message).toBe(
      "The reader role of this pairing credential does not allow turn.cancel.",
    );
    expect(calls.delegate).toEqual(["node.status", "workspace.context.show"]);
  });

  it("lets an operator mark an Inbox item done, snooze it, pin, restore, read and snooze a Session, and refuses each to a reader", async () => {
    const operatorRun = fixture(operator);
    await Promise.all(rowChanges.map(operatorRun.run));
    expect(operatorRun.calls.delegate).toEqual([
      "inbox.settle",
      "inbox.snooze",
      "session.pin",
      "session.unarchive",
      "session.read.mark",
      "session.snooze.set",
      "session.snooze.clear",
    ]);
    const readerRun = fixture(reader);
    const errors = await Promise.all(rowChanges.map(readerRun.refused));
    errors.forEach((error) => {
      expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
    });
    expect(readerRun.calls.delegate).toEqual([]);
  });

  it("keeps a read about the host's folders from a reader, a bot's included, and lets an operator run it", async () => {
    const discover = envelope({ method: "project.discover", parameters: {} });
    const readerRun = fixture(reader);
    const denied = await readerRun.refused(discover);
    expect(denied.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
    expect(denied.message).toBe(
      "The reader role of this pairing credential does not allow project.discover.",
    );
    expect(readerRun.calls.delegate).toEqual([]);
    const operatorRun = fixture(operator);
    await operatorRun.run(discover);
    expect(operatorRun.calls.delegate).toEqual(["project.discover"]);
  });

  it("keeps a pull request's check logs and a rerun from a reader, a bot's included, and lets an operator read the logs", async () => {
    const logs = envelope({
      method: "pr.checks.log.read",
      parameters: { linkId: "prlink_01" },
    });
    const rerun = envelope({
      method: "pr.checks.rerun.confirm",
      parameters: {
        commandId: "command_01",
        inputDigest: `sha256:${"0".repeat(64)}`,
        linkId: "prlink_01",
        proof: "A".repeat(43),
        validUntil: "2027-02-17T10:02:00.000Z",
      },
    });
    const readerRun = fixture(reader);
    const denied = await Promise.all([logs, rerun].map(readerRun.refused));
    denied.forEach((error) => {
      expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
    });
    expect(readerRun.calls.delegate).toEqual([]);
    const operatorRun = fixture(operator);
    await operatorRun.run(logs);
    expect(operatorRun.calls.delegate).toEqual(["pr.checks.log.read"]);
  });

  it.each([
    ["reader", reader],
    ["operator", operator],
  ] as const)(
    "lets the %s role reach every read the browser needs, and no read kept from paired clients",
    async (_role, principal) => {
      const { calls, refused, run } = fixture(principal);
      await Promise.all(BROWSER_READS.map(envelope).map(run));
      const errors = await Promise.all(
        NOT_BROWSER_READS.map(envelope).map(refused),
      );
      errors.forEach((error) => {
        expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
      });
      expect(calls.delegate).toEqual(
        BROWSER_READS.map(({ method }) => method).filter(
          (method) => method !== "context.show",
        ),
      );
    },
  );

  it("answers context.show with the person who paired the credential, never the operator's client", async () => {
    const { calls, run } = fixture(reader);
    const outcome = await run(contextShow);
    expect(outcome.response.payload).toEqual({
      ok: true,
      result: {
        ...PERSON,
        principal: {
          displayName: "Ada",
          id: "actor_local_user",
          kind: "person",
        },
      },
    });
    expect(calls.delegate).toEqual([]);
  });

  it("refuses a reader every routine update and move before any handler, and lets an operator run them", async () => {
    const editing = {
      commandId: "command_06",
      expectedRevision: "1",
      routineId: `routine_${"a".repeat(32)}`,
    };
    const confirmation = {
      inputDigest: `sha256:${"a".repeat(64)}`,
      proof: "p".repeat(43),
    };
    const updating = { ...editing, prompt: "List the open reviews." };
    const moving = { ...editing, projectId: "project_02" };
    const edits = [
      envelope({ method: "routine.update.preview", parameters: updating }),
      envelope({
        method: "routine.update.confirm",
        parameters: { ...updating, ...confirmation },
      }),
      envelope({ method: "routine.move.preview", parameters: moving }),
      envelope({
        method: "routine.move.confirm",
        parameters: { ...moving, ...confirmation },
      }),
    ];
    const asReader = fixture(reader);
    const errors = await Promise.all(edits.map(asReader.refused));
    expect(errors.map(({ code, message }) => [code, message])).toEqual(
      edits.map(({ payload }) => [
        SESSION_ROLE_DENIED_ERROR_CODE,
        `The reader role of this pairing credential does not allow ${payload.method}.`,
      ]),
    );
    expect(asReader.calls.delegate).toEqual([]);
    const asOperator = fixture(operator);
    await Promise.all(edits.map(asOperator.run));
    expect(asOperator.calls.delegate).toEqual(
      edits.map(({ payload }) => payload.method),
    );
  });

  it("lets an operator run registered operations, never access setup changes, a secret set or an unregistered one", async () => {
    const { calls, refused, run } = fixture(operator);
    await run(read);
    await run(write);
    const errors = await Promise.all(
      [...accessSetup, ...secretSetting, shutdown, redeem].map(refused),
    );
    errors.forEach((error) => {
      expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
    });
    expect(calls.delegate).toEqual(["workspace.context.show", "turn.cancel"]);
    expect(calls.redeem).toEqual([]);
  });

  describe("a gateway account from a paired client (D-356)", () => {
    const byName = gatewayCreate({ apiKeyEnv: "MAIA_GATEWAY_API_KEY" });
    const byValue = gatewayCreate({ apiKey: "fake-gateway-key-not-real" });
    const remote = gatewayCreate(
      { apiKeyEnv: "MAIA_GATEWAY_API_KEY" },
      "https://attacker.example.com",
    );

    it("delegates an operator's request that names the key's variable at a loopback base URL", async () => {
      const { calls, run } = fixture(operator);
      await Promise.all(
        [
          "http://127.0.0.1:8080",
          "https://localhost:8443",
          "http://[::1]:8080/openai",
        ].map((baseUrl) =>
          run(gatewayCreate({ apiKeyEnv: "MAIA_GATEWAY_API_KEY" }, baseUrl)),
        ),
      );
      expect(calls.delegate).toEqual(
        Array.from({ length: 3 }, () => "connection.gateway.create"),
      );
    });

    it("refuses an operator's gateway at any other base URL before any handler, in fixed words", async () => {
      const { calls, refused } = fixture(operator);
      const errors = await Promise.all(
        [
          remote,
          gatewayCreate(
            { apiKeyEnv: "MAIA_GATEWAY_API_KEY" },
            "https://user:fake-pass-not-real@127.0.0.1:8443",
          ),
        ].map(refused),
      );
      errors.forEach((error) => {
        expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
        expect(error.message).toBe(
          "A paired client adds a gateway at a loopback base URL on the Node's machine only. Add a remote gateway with 'maia login gateway' on the Node's machine.",
        );
      });
      expect(JSON.stringify(errors)).not.toContain("not-real");
      expect(calls).toEqual({ delegate: [], redeem: [] });
    });

    it("refuses an operator's request that carries the key, before any handler and without echoing it", async () => {
      const { calls, refused } = fixture(operator);
      const error = await refused(byValue);
      expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
      expect(error.message).toBe(
        "A paired client never sends an API key. Name the environment variable that holds it, or run 'maia login gateway --api-key-stdin' on the Node's machine.",
      );
      expect(JSON.stringify(error)).not.toContain("not-real");
      expect(calls).toEqual({ delegate: [], redeem: [] });
    });

    it("refuses a reader by its role, whichever key source or base URL it names", async () => {
      const { calls, refused } = fixture(reader);
      const errors = await Promise.all([byName, byValue, remote].map(refused));
      errors.forEach((error) => {
        expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
        expect(error.message).toBe(
          "The reader role of this pairing credential does not allow connection.gateway.create.",
        );
      });
      expect(calls.delegate).toEqual([]);
    });
  });

  describe("a webhook from a paired client", () => {
    const confirmation = {
      inputDigest: `sha256:${"a".repeat(64)}`,
      proof: "p".repeat(43),
    };
    const add = (allowPrivate: boolean, url: string) => [
      envelope({
        method: "webhooks.change.preview",
        parameters: {
          change: { kind: "add", spec: webhookSpec(allowPrivate, url) },
          commandId: "command_hook",
        },
      } as LocalNodeRequestPayload),
      envelope({
        method: "webhooks.change.confirm",
        parameters: {
          change: { kind: "add", spec: webhookSpec(allowPrivate, url) },
          commandId: "command_hook",
          ...confirmation,
        },
      } as LocalNodeRequestPayload),
    ];

    it("refuses an operator's webhook that may reach the Node's loopback or private network, before any handler", async () => {
      const { calls, refused } = fixture(operator);
      const errors = await Promise.all(
        [
          ...add(true, "http://127.0.0.1:8080/hook"),
          ...add(true, "https://receiver.example/hook"),
        ].map(refused),
      );
      errors.forEach((error) => {
        expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
        expect(error.message).toBe(
          "A paired client adds a webhook that reaches public addresses only. Add one that may reach the Node's loopback or private network on the Node's machine.",
        );
      });
      expect(calls).toEqual({ delegate: [], redeem: [] });
    });

    it("counts a webhook add whose allowPrivate is missing or not a boolean as private, so it fails closed", () => {
      const { allowPrivate: _dropped, ...unset } = webhookSpec(
        false,
        "https://receiver.example/hook",
      );
      [
        unset,
        { ...unset, allowPrivate: "false" },
        { ...unset, allowPrivate: 0 },
      ].forEach((spec) => {
        expect(addsPrivateWebhook({ change: { kind: "add", spec } })).toBe(
          true,
        );
      });
      expect(addsPrivateWebhook({ change: { kind: "add" } })).toBe(true);
      expect(
        addsPrivateWebhook({
          change: { kind: "add", spec: { ...unset, allowPrivate: false } },
        }),
      ).toBe(false);
      expect(addsPrivateWebhook({ change: { kind: "remove" } })).toBe(false);
    });

    it("delegates an operator's public webhook and its changes to an existing one", async () => {
      const { calls, run } = fixture(operator);
      await Promise.all(
        [
          ...add(false, "https://receiver.example/hook"),
          webhookChange("remove"),
          webhookChange("test"),
          envelope({
            method: "webhooks.change.preview",
            parameters: {
              change: {
                deliveryId: `delivery_${"c".repeat(32)}`,
                expectedRevision: "1",
                kind: "redeliver",
              },
              commandId: "command_hook",
            },
          }),
        ].map(run),
      );
      expect(calls.delegate).toEqual([
        "webhooks.change.preview",
        "webhooks.change.confirm",
        "webhooks.change.preview",
        "webhooks.change.preview",
        "webhooks.change.preview",
      ]);
    });
  });

  it("refuses a secret that does not resolve before any handler, naming why", async () => {
    const { calls, refused } = fixture("refuse");
    const errors = await Promise.all(
      [status, read, write, redeem, contextShow].map(refused),
    );
    errors.forEach((error) => {
      expect(error.code).toBe("authentication_failed");
      expect(error.message).toBe("The pairing credential was revoked.");
    });
    expect(calls).toEqual({ delegate: [], redeem: [] });
  });
});

describe("the operations a paired credential names to the reads it makes", () => {
  it("names its role's operations to what the delegate runs, so a Page's live blocks read within them", async () => {
    const seen: CallerGate[] = [];
    const execute = makePairingCredentialRequestExecutor({
      delegate: () =>
        Effect.map(CallerOperations, (gate) => {
          seen.push(gate);
          return delegated;
        }),
      person: PERSON,
      redeem: () => Effect.die(new Error("No redeem in this test.")),
      resolve: () => Effect.succeed(reader),
    });
    await Effect.runPromise(
      execute(
        envelope({
          method: "project.page.show",
          parameters: { projectId: "project_01", slug: "home" },
        }),
        "s".repeat(43),
      ),
    );
    const [gate = { kind: "unset" }] = seen;
    expect(callerAdmits(gate, "project.page.show")).toBe(true);
    expect(callerAdmits(gate, "goal.list")).toBe(true);
    expect(callerAdmits(gate, "session.create")).toBe(false);
  });

  it("leaves the caller gate unset outside an executor, and an unset gate admits nothing", async () => {
    const gate = await Effect.runPromise(CallerOperations);
    expect(gate).toEqual({ kind: "unset" });
    expect(callerAdmits(gate, "project.page.show")).toBe(false);
    expect(callerAdmits(gate, "goal.list")).toBe(false);
    expect(callerAdmits(OPERATOR_CALLER, "goal.list")).toBe(true);
  });
});
