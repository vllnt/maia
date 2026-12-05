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
  confirmAgain,
  confirmCommand,
  NO_COMMANDS,
  offerOf,
  readCommandList,
  readCommandLists,
  sendOffer,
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

/** The lists one read of the Session takes in. */
const readLists = (page: Page) =>
  Effect.runPromise(
    readCommandLists([SESSION]).pipe(Effect.provide(layerOf(page))),
  );

describe("readCommandLists", () => {
  it("lists each Session it read", async () => {
    const lists = await readLists(commandNodePage());
    expect(lists.get(SESSION)?.executor).toBe("Claude Code");
  });

  it.each([
    "command_not_implemented",
    "unsupported_method",
    "authorization_failed",
  ])(
    "lists no command to run for a Session the Node answers with %s",
    async (code) => {
      const lists = await readLists(
        commandNodePage({ listFails: { code, message: "No." } }),
      );
      expect(lists.get(SESSION)).toBe(NO_COMMANDS);
    },
  );

  it("fails the read on a fault that may pass, so the page reads again soon", async () => {
    const failing = commandNodePage({
      listFails: { code: "storage_unavailable", message: "No." },
    });
    expect(await run(failing, readCommandLists([SESSION]))).toMatchObject({
      _tag: "Failure",
    });
    expect(sentOf(failing, "session.command.list")).toHaveLength(1);
  });
});

describe("offerOf", () => {
  it("names the Session's current revision, the command and its text", async () => {
    const page = commandNodePage();
    const result = await run(
      page,
      offerOf({ name: "compact", sessionId: SESSION, text: "keep the tests" }),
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
    await run(page, offerOf({ name: "review", sessionId: SESSION }));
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
      return yield* sendOffer(PREVIEW);
    }).pipe(Effect.provide(Layer.mergeAll(TestClock.layer(), layerOf(page)))),
  );

describe("sendOffer", () => {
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

describe("the words of a refusal", () => {
  it("says a refused preview in plain words, never its operation ID", async () => {
    const page = commandNodePage({
      previewFails: {
        code: "session_command_refused",
        message: "The command /login is refused: use connection.login.start.",
      },
    });
    expect(
      await run(page, offerOf({ name: "login", sessionId: SESSION })),
    ).toMatchObject({
      failure: {
        text: "This Session's executor does not take that command now.",
      },
    });
  });

  it.each(["conflict", "storage_conflict"])(
    "takes a %s on confirm as an offer that no longer holds",
    async (code) => {
      const page = commandNodePage({
        confirmFails: { code, message: "The Session moved on." },
      });
      expect(await run(page, sendOffer(PREVIEW))).toMatchObject({
        success: "expired",
      });
    },
  );

  it("takes no answer to a confirmation as one that may have run, and confirms again under the same command ID", async () => {
    const page = commandNodePage({
      confirmFails: { code: "outcome_unknown", message: "No answer." },
    });
    expect(await run(page, sendOffer(PREVIEW))).toMatchObject({
      success: "unanswered",
    });
    expect(await run(page, confirmAgain(PREVIEW))).toMatchObject({
      success: "unanswered",
    });
    expect(
      sentOf(page, "session.command.confirm").map(({ commandId }) => commandId),
    ).toEqual(["command_preview", "command_preview"]);
    expect(await run(commandNodePage(), confirmAgain(PREVIEW))).toMatchObject({
      success: "sent",
    });
  });

  it("keeps a retry that meets a conflict past the offer's end as one that may have run, never expired", async () => {
    const page = commandNodePage({
      confirmFails: { code: "storage_conflict", message: "It expired." },
    });
    const retried = await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(VALID_UNTIL) + 1);
        return yield* confirmAgain(PREVIEW);
      }).pipe(Effect.provide(Layer.mergeAll(TestClock.layer(), layerOf(page)))),
    );
    expect(retried).toBe("unanswered");
    expect(sentOf(page, "session.command.confirm")).toHaveLength(1);
  });

  it("keeps a preview the Node never answered marked so", async () => {
    const page = commandNodePage({
      previewFails: { code: "outcome_unknown", message: "No answer." },
    });
    expect(
      await run(page, offerOf({ name: "compact", sessionId: SESSION })),
    ).toMatchObject({ failure: { unanswered: true } });
  });

  it("says any other refusal of a confirmation in plain words", async () => {
    const page = commandNodePage({
      confirmFails: {
        code: "session_command_refused",
        message: "Refused: session.command.confirm.",
      },
    });
    expect(await run(page, sendOffer(PREVIEW))).toMatchObject({
      failure: {
        text: "This Session's executor does not take that command now.",
      },
    });
  });
});
