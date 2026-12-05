import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  commandNodePage,
  sentOf,
  SESSION,
  SESSION_REVISION,
  VALID_UNTIL,
} from "../../testing/session-command-fixtures";

import type { CommandPreview } from "./map";
import {
  confirmCommand,
  confirmUnlessExpired,
  makeCommandCache,
  previewCommand,
  readCommandList,
  readCommandLists,
} from "./programs";

type Page = ReturnType<typeof commandNodePage>;

const layerOf = (page: Page) =>
  Layer.succeed(Connection, makeConnection(page.platform));

const run = <TValue, TError>(
  page: Page,
  program: Effect.Effect<TValue, TError, Connection>,
) =>
  Effect.runPromise(Effect.result(program).pipe(Effect.provide(layerOf(page))));

const PREVIEW: CommandPreview = {
  arguments: "keep the tests",
  class: "mutating",
  command: "compact",
  commandId: "command_preview",
  expectedRevision: SESSION_REVISION,
  inputDigest: "a".repeat(64),
  method: "session.command.preview",
  proof: "b".repeat(43),
  sessionId: SESSION,
  validUntil: VALID_UNTIL,
};

describe("readCommandList", () => {
  it("reads the Session's commands and groups them under the executor", async () => {
    const page = commandNodePage();
    const result = await run(page, readCommandList(SESSION));
    expect(sentOf(page, "session.command.list")).toEqual([
      { sessionId: SESSION },
    ]);
    expect(result).toMatchObject({
      _tag: "Success",
      success: { executor: "Claude Code" },
    });
  });
});

describe("readCommandLists", () => {
  it("keeps a Session's last good list when a read fails", async () => {
    const cache = makeCommandCache();
    const first = await Effect.runPromise(
      readCommandLists([SESSION], cache).pipe(
        Effect.provide(layerOf(commandNodePage())),
      ),
    );
    const failing = commandNodePage({ listFails: true });
    const second = await Effect.runPromise(
      readCommandLists([SESSION, "session_two"], cache).pipe(
        Effect.provide(layerOf(failing)),
      ),
    );
    expect(sentOf(failing, "session.command.list")).toHaveLength(2);
    expect(second.get(SESSION)).toEqual(first.get(SESSION));
    expect(second.has("session_two")).toBe(false);
  });
});

describe("previewCommand", () => {
  it("names the Session's current revision, the command and its text", async () => {
    const page = commandNodePage();
    const result = await run(
      page,
      previewCommand(SESSION, "compact", "keep the tests"),
    );
    expect(sentOf(page, "session.show")).toEqual([{ sessionId: SESSION }]);
    const [sent] = sentOf(page, "session.command.preview");
    expect(sent).toMatchObject({
      arguments: "keep the tests",
      command: "compact",
      expectedRevision: SESSION_REVISION,
      sessionId: SESSION,
    });
    expect(sent?.commandId).toEqual(expect.any(String));
    expect(result).toMatchObject({
      _tag: "Success",
      success: { class: "mutating" },
    });
  });

  it("sends no text when the command has none", async () => {
    const page = commandNodePage();
    await run(page, previewCommand(SESSION, "review"));
    expect(sentOf(page, "session.command.preview")[0]).not.toHaveProperty(
      "arguments",
    );
  });
});

describe("confirmCommand", () => {
  it("repeats the preview under its own command ID", async () => {
    const page = commandNodePage();
    await run(page, confirmCommand(PREVIEW));
    expect(sentOf(page, "session.command.confirm")).toEqual([
      {
        arguments: "keep the tests",
        command: "compact",
        commandId: "command_preview",
        expectedRevision: SESSION_REVISION,
        inputDigest: PREVIEW.inputDigest,
        proof: PREVIEW.proof,
        sessionId: SESSION,
        validUntil: VALID_UNTIL,
      },
    ]);
  });
});

/** Confirms the preview with the test clock at `time`. */
const confirmAt = (time: string, page: Page) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(time));
      return yield* confirmUnlessExpired(PREVIEW);
    }).pipe(Effect.provide(Layer.mergeAll(TestClock.layer(), layerOf(page)))),
  );

describe("confirmUnlessExpired", () => {
  it("confirms while the offer holds", async () => {
    const page = commandNodePage();
    expect(await confirmAt("2999-01-01T00:00:29.999Z", page)).toBe("sent");
    expect(sentOf(page, "session.command.confirm")).toHaveLength(1);
  });

  it("sends nothing once the offer ran out", async () => {
    const page = commandNodePage();
    expect(await confirmAt(VALID_UNTIL, page)).toBe("expired");
    expect(sentOf(page, "session.command.confirm")).toEqual([]);
  });
});
