import { Effect, Layer, Ref } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  fakePage,
  refused,
  type Sent,
  sessionRecord,
  succeeded,
} from "../../testing/fake-page";
import { makeReadingSessions } from "../review";

import type { ForkPreview, SwitchPreview } from "./map";
import {
  confirmFork,
  confirmSwitch,
  previewFork,
  previewSwitch,
  readChangedFiles,
  readPlacementRefusals,
} from "./programs";

const layerOf = (page: ReturnType<typeof fakePage>) =>
  Layer.succeed(Connection, makeConnection(page.platform));

const PREVIEW: ForkPreview = {
  commandId: "command_one",
  expectedRevision: "4",
  inputDigest: "a".repeat(64),
  method: "session.fork.preview",
  path: "context-handoff",
  proof: "b".repeat(43),
  sessionId: "session_one",
  turnId: "turn_three",
  validUntil: "2026-11-26T18:45:00.000Z",
};

const WORKTREE = {
  baseRef: "main",
  baseRevision: "a".repeat(40),
  branch: "maia/one",
  setup: "none",
  state: "active",
} as const;

/** What a coding Session carries: an executor and its worktree. */
const CODING = {
  executor: { connectionId: "connection_one", kind: "claude-code" },
  worktree: WORKTREE,
} as const;

const methodOf = (sent: Sent): string =>
  String(Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "method"));

/** A Node where `session_one` has a worktree and `session_two` has none. */
const codingNode = (sent: Sent): Response => {
  if (methodOf(sent) === "session.diff")
    return succeeded(sent, {
      files: [{ additions: 1, deletions: 0, path: "src/one.ts" }],
      method: "session.diff",
    });
  const sessionId = sent.body.includes('"session_one"')
    ? "session_one"
    : "session_two";
  return succeeded(sent, {
    method: "session.show",
    session: sessionRecord(
      sessionId,
      sessionId === "session_one" ? CODING : {},
    ),
  });
};

describe("readChangedFiles", () => {
  it("reads each Session's counts side by side, and links no file where the Node refuses", async () => {
    const page = fakePage(refused);
    const reading = makeReadingSessions();
    await Effect.runPromise(
      Ref.set(
        reading,
        new Map([
          ["session_one", true],
          ["session_two", true],
        ]),
      ),
    );
    const files = await Effect.runPromise(
      readChangedFiles(["session_one", "session_two"], reading).pipe(
        Effect.provide(layerOf(page)),
      ),
    );
    expect([...files.entries()]).toEqual([
      ["session_one", []],
      ["session_two", []],
    ]);
    // A refusal also rechecks the Node (`node.status`); the reads are the diffs.
    const diffs = page.sent.filter(({ body }) =>
      body.includes('"method":"session.diff"'),
    );
    expect(diffs).toHaveLength(2);
    expect(diffs[0]?.body).toContain('"stat":true');
  });

  it("asks for a diff only of a Session whose record names a worktree", async () => {
    const page = fakePage(codingNode);
    const reading = makeReadingSessions();
    await Effect.runPromise(
      readChangedFiles(["session_one", "session_two"], reading).pipe(
        Effect.provide(layerOf(page)),
      ),
    );
    const methods = page.sent.map((sent) => methodOf(sent));
    expect(methods.filter((method) => method === "session.show")).toHaveLength(
      2,
    );
    const diffs = page.sent.filter((sent) => methodOf(sent) === "session.diff");
    expect(diffs).toHaveLength(1);
    expect(diffs[0]?.body).toContain('"session_one"');
    expect([...(await Effect.runPromise(Ref.get(reading)))].toSorted()).toEqual(
      [
        ["session_one", true],
        ["session_two", false],
      ],
    );
  });
});

describe("previewFork", () => {
  it("asks the Node for a preview and fails with its words", async () => {
    const page = fakePage(refused);
    const failure = await Effect.runPromise(
      previewFork("session_one").pipe(
        Effect.flip,
        Effect.provide(layerOf(page)),
      ),
    );
    expect(failure.text).not.toBe("");
    expect(page.sent[0]?.body).toContain('"method":"session.fork.preview"');
  });
});

describe("confirmFork", () => {
  it("repeats what the preview bound under the preview's own command id", async () => {
    const page = fakePage(refused);
    await Effect.runPromise(
      confirmFork(PREVIEW).pipe(Effect.flip, Effect.provide(layerOf(page))),
    );
    const body = page.sent[0]?.body ?? "";
    expect(body).toContain('"method":"session.fork.confirm"');
    expect(body).toContain('"commandId":"command_one"');
    expect(body).toContain(`"proof":"${"b".repeat(43)}"`);
    expect(body).toContain(`"inputDigest":"${"a".repeat(64)}"`);
    expect(body).toContain('"turnId":"turn_three"');
    expect(body).toContain('"expectedRevision":"4"');
    expect(body).not.toContain('"checkpoint"');
  });
});

const TARGET = {
  connectionId: "account-two",
  executor: "exec-two",
  model: "model-two",
};

const SWITCH: SwitchPreview = {
  commandId: "command_two",
  expectedRevision: "4",
  inputDigest: "c".repeat(64),
  method: "session.switch.preview",
  path: "context-handoff",
  proof: "d".repeat(43),
  sessionId: "session_one",
  target: TARGET,
  validUntil: "2026-11-26T18:45:00.000Z",
};

describe("previewSwitch and confirmSwitch", () => {
  it("asks for a preview of the named target, then repeats what it bound under its own command id", async () => {
    const page = fakePage(refused);
    await Effect.runPromise(
      Effect.all([
        Effect.flip(previewSwitch("session_one", TARGET)),
        Effect.flip(confirmSwitch(SWITCH)),
      ]).pipe(Effect.provide(layerOf(page))),
    );
    const bodies = page.sent.map(({ body }) => body);
    const preview = bodies.find((body) =>
      body.includes('"method":"session.switch.preview"'),
    );
    const confirm = bodies.find((body) =>
      body.includes('"method":"session.switch.confirm"'),
    );
    expect(preview).toContain('"method":"session.switch.preview"');
    expect(preview).toContain(`"target":${JSON.stringify(SWITCH.target)}`);
    expect(confirm).toContain('"method":"session.switch.confirm"');
    expect(confirm).toContain('"commandId":"command_two"');
    expect(confirm).toContain(`"target":${JSON.stringify(SWITCH.target)}`);
    expect(confirm).toContain(`"proof":"${"d".repeat(43)}"`);
    expect(confirm).toContain('"expectedRevision":"4"');
  });
});

const SENTENCE = "Disk free 3% is below the 5% a new Session needs.";

/** The limit `SENTENCE` names, as the fields a refused placement read carries with it. */
const DISK_REFUSAL = {
  code: "saturated",
  measured: 3,
  required: 5,
  resource: "disk",
  saturation: "host",
} as const;

const executorOf = (sent: Sent): string =>
  String(
    Reflect.get(
      Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "parameters"),
      "executor",
    ),
  );

/** A Node with room for `exec-one`, none for `exec-two`, and a refused read for any other. */
const placementNode = (sent: Sent): Response => {
  const executor = executorOf(sent);
  if (executor !== "exec-one" && executor !== "exec-two") return refused(sent);
  const room = executor === "exec-one";
  return succeeded(sent, {
    capacity: { activeSessions: 1, maximumActiveSessions: 4 },
    executor: { accounts: 1, id: executor, registered: true },
    login: "signed-in",
    method: "session.placement.show",
    ready: room,
    ...(room ? {} : { reason: SENTENCE, refusal: DISK_REFUSAL }),
  });
};

describe("readPlacementRefusals", () => {
  it("asks the Node before a start and keeps the refusals alone; a refused read blocks nothing", async () => {
    const page = fakePage(placementNode);
    const refusals = await Effect.runPromise(
      readPlacementRefusals(["exec-one", "exec-two", "exec-three"]).pipe(
        Effect.provide(layerOf(page)),
      ),
    );
    expect(
      page.sent
        .map(methodOf)
        .filter((method) => method === "session.placement.show"),
    ).toHaveLength(3);
    expect([...refusals]).toEqual([
      [
        "exec-two",
        {
          reason: SENTENCE,
          text: "This machine cannot start a Session with that executor now.",
        },
      ],
    ]);
  });
});

const AT = "2026-11-23T08:00:00.000Z";

/** A receipt the fake Node answers with, targeting `id`. */
const receiptOf = (method: string, commandId: string, id: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: AT,
  eventCursor: "9",
  method,
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id, type: method === "turn.send" ? "turn" : "session" },
  updatedAt: AT,
});

const HANDOFF = "Earlier turns of session_one.";

const parametersOf = (sent: Sent): Record<string, unknown> =>
  Reflect.get(
    Reflect.get(JSON.parse(sent.body), "payload"),
    "parameters",
  ) as Record<string, unknown>;

/**
 * A Node that confirms a fork or switch with `session_new`, idle, with a
 * handoff for a fork that reruns a turn alone, then starts it, shows it
 * running at revision 3 and takes the handoff as `turn_new`.
 */
const successorNode = (sent: Sent): Response => {
  const method = methodOf(sent);
  const { commandId, rerun } = parametersOf(sent);
  const command = String(commandId);
  switch (method) {
    case "session.fork.confirm":
    case "session.switch.confirm":
      return succeeded(sent, {
        delivery: "new",
        ...(rerun === undefined ? {} : { handoff: HANDOFF }),
        method,
        path: "context-handoff",
        receipt: receiptOf("session.create", command, "session_new"),
        session: sessionRecord("session_new", { state: "idle" }),
        sourceSessionId: "session_one",
      });
    case "session.start":
      return succeeded(sent, {
        delivery: "new",
        method,
        receipt: receiptOf(method, command, "session_new"),
        session: sessionRecord("session_new", {
          revision: "2",
          state: "starting",
        }),
      });
    case "session.show":
      return succeeded(sent, {
        method,
        session: sessionRecord("session_new", { revision: "3" }),
      });
    case "turn.send":
      return succeeded(sent, {
        delivery: "new",
        method,
        receipt: receiptOf(method, command, "turn_new"),
        turn: {
          createdAt: AT,
          id: "turn_new",
          input: { text: HANDOFF, type: "text" },
          revision: "1",
          schemaVersion: 1,
          sessionId: "session_new",
          sessionRevision: "3",
          state: "queued",
          updatedAt: AT,
        },
      });
    default:
      return refused(sent);
  }
};

/** The mutations a confirmation sent, with the parameters that name each step. */
const stepsOf = (page: ReturnType<typeof fakePage>) =>
  page.sent
    .filter((sent) => ["session.start", "turn.send"].includes(methodOf(sent)))
    .map((sent) => {
      const parameters = parametersOf(sent);
      const text: unknown = Reflect.get(new Object(parameters.input), "text");
      return [
        methodOf(sent),
        parameters.commandId,
        parameters.expectedRevision,
        text,
      ];
    });

describe("a confirmed fork or switch", () => {
  it("starts the new Session idle and sends no turn, as the CLI does", async () => {
    const page = fakePage(successorNode);
    const [forked, switched] = await Effect.runPromise(
      Effect.all([confirmFork(PREVIEW), confirmSwitch(SWITCH)]).pipe(
        Effect.provide(layerOf(page)),
      ),
    );
    expect(stepsOf(page)).toEqual([
      ["session.start", "command_one.start", "1", undefined],
      ["session.start", "command_two.start", "1", undefined],
    ]);
    expect(forked.session.id).toBe("session_new");
    expect(switched.session.id).toBe("session_new");
  });

  it("sends a rerunning fork's handoff as its first turn", async () => {
    const page = fakePage(successorNode);
    await Effect.runPromise(
      confirmFork({ ...PREVIEW, rerun: {} }).pipe(
        Effect.provide(layerOf(page)),
      ),
    );
    expect(stepsOf(page)).toEqual([
      ["session.start", "command_one.start", "1", undefined],
      ["turn.send", "command_one.send", "3", HANDOFF],
    ]);
  });

  it("says the new Session did not take the conversation when it fails to run, and sends nothing", async () => {
    const page = fakePage((sent) =>
      methodOf(sent) === "session.show"
        ? succeeded(sent, {
            method: "session.show",
            session: sessionRecord("session_new", {
              revision: "3",
              state: "failed",
            }),
          })
        : successorNode(sent),
    );
    const failure = await Effect.runPromise(
      Effect.flip(confirmFork(PREVIEW)).pipe(Effect.provide(layerOf(page))),
    );
    expect(failure.text).toBe(
      "The new Session session_new is failed, so it did not take the conversation; it stays in the Session list.",
    );
    expect(stepsOf(page)).toEqual([
      ["session.start", "command_one.start", "1", undefined],
    ]);
  });
});
