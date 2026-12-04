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
  startSuccessor,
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

const SWITCH: SwitchPreview = {
  commandId: "command_two",
  expectedRevision: "4",
  inputDigest: "c".repeat(64),
  method: "session.switch.preview",
  path: "context-handoff",
  proof: "d".repeat(43),
  sessionId: "session_one",
  target: { model: "model-two" },
  validUntil: "2026-11-26T18:45:00.000Z",
};

describe("previewSwitch and confirmSwitch", () => {
  it("asks for a preview of the named target, then repeats what it bound under its own command id", async () => {
    const page = fakePage(refused);
    await Effect.runPromise(
      Effect.all([
        Effect.flip(previewSwitch("session_one", { executor: "exec-two" })),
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
    expect(preview).toContain('"target":{"executor":"exec-two"}');
    expect(confirm).toContain('"method":"session.switch.confirm"');
    expect(confirm).toContain('"commandId":"command_two"');
    expect(confirm).toContain('"target":{"model":"model-two"}');
    expect(confirm).toContain(`"proof":"${"d".repeat(43)}"`);
    expect(confirm).toContain('"expectedRevision":"4"');
  });
});

describe("startSuccessor", () => {
  it("starts the new Session at its revision under a command id drawn from the confirm's", async () => {
    const page = fakePage(refused);
    await Effect.runPromise(
      Effect.flip(
        startSuccessor("command_two", { id: "session_new", revision: "1" }),
      ).pipe(Effect.provide(layerOf(page))),
    );
    const start = page.sent
      .map(({ body }) => body)
      .find((body) => body.includes('"method":"session.start"'));
    expect(start).toContain('"method":"session.start"');
    expect(start).toContain('"commandId":"command_two.start"');
    expect(start).toContain('"sessionId":"session_new"');
    expect(start).toContain('"expectedRevision":"1"');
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
