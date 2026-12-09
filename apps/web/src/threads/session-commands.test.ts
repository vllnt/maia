import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../connection";
import {
  failedWith,
  fakePage,
  sessionRecord,
  succeeded,
} from "../testing/fake-page";

import {
  archiveCurrent,
  archiveSession,
  pinCurrent,
  renameCurrent,
  renameSession,
  type SessionTarget,
  settingsCurrent,
  stopSession,
  unarchiveCurrent,
} from "./session-commands";

/** The wire value that restores the model default. */
const defaultEffort: null = JSON.parse("null");

const TARGET: SessionTarget = { revision: "4", sessionId: "session_one" };

/** Runs a command against a Node that refuses it with its own text, and returns the request and the failure text. */
const refusedRun = async (
  command: (
    target: SessionTarget,
  ) => Effect.Effect<unknown, { readonly text: string }, Connection>,
) => {
  const page = fakePage((sent) =>
    failedWith(sent, {
      code: "storage_conflict",
      message: "The Session has a newer revision.",
    }),
  );
  const failure = await Effect.runPromise(
    command(TARGET).pipe(
      Effect.flip,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  const body = page.sent[0]?.body ?? "{}";
  return {
    body,
    failure,
    payload: JSON.parse(body) as { payload?: { parameters?: object } },
  };
};

/** A Session the picker shows at revision 8, which a turn has moved to 12 on the Node. */
const movedOnPage = (secondWrite: "conflicts" | "lands") => {
  let writes = 0;
  return fakePage((sent) => {
    if (sent.body.includes("session.show"))
      return succeeded(sent, {
        method: "session.show",
        session: sessionRecord("session_one", { revision: "12" }),
      });
    const { payload } = JSON.parse(sent.body) as {
      payload: { parameters: { commandId: string; expectedRevision: string } };
    };
    writes += 1;
    if (
      payload.parameters.expectedRevision !== "12" ||
      secondWrite === "conflicts"
    )
      return failedWith(sent, {
        code: "storage_conflict",
        message: `The session revision changed before the settings change: it is now ${writes === 1 ? "12" : "13"}; retry at that revision with the same command id.`,
      });
    const { commandId } = payload.parameters;
    return succeeded(sent, {
      delivery: "new",
      method: "session.settings.set",
      receipt: {
        actorId: "actor_local_user",
        aggregateRevision: "13",
        commandId,
        createdAt: "2026-11-23T08:00:00.000Z",
        eventCursor: "9",
        method: "session.settings.set",
        receiptId: `receipt_${commandId}`,
        schemaVersion: 1,
        state: "succeeded",
        target: { id: "session_one", type: "session" },
        updatedAt: "2026-11-23T08:00:00.000Z",
      },
      session: sessionRecord("session_one", {
        executor: {
          connectionId: "connection_codex",
          effort: "high",
          kind: "codex-cli",
        },
        revision: "13",
      }),
    });
  });
};

/** The `session.settings.set` requests the page sent, in order. */
const settingsWrites = (page: { readonly sent: readonly { body: string }[] }) =>
  page.sent
    .map(
      ({ body }) =>
        JSON.parse(body) as {
          payload: {
            method: string;
            parameters: { commandId: string; expectedRevision: string };
          };
        },
    )
    .filter(({ payload }) => payload.method === "session.settings.set")
    .map(({ payload }) => payload.parameters);

describe("a pick at the revision the picker shows", () => {
  it("lands after a turn moved the Session on: once more at the Node's revision, under the same command", async () => {
    const page = movedOnPage("lands");
    const result = await Effect.runPromise(
      settingsCurrent("session_one", {
        effort: "high",
        expectedRevision: "8",
      }).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(result.session.executor?.effort).toBe("high");
    const [first, second] = settingsWrites(page);
    expect(first?.expectedRevision).toBe("8");
    expect(second?.expectedRevision).toBe("12");
    expect(second?.commandId).toBe(first?.commandId);
  });

  it("says plainly that the Session changed when the second try conflicts too", async () => {
    const page = movedOnPage("conflicts");
    const failure = await Effect.runPromise(
      settingsCurrent("session_one", {
        effort: "high",
        expectedRevision: "8",
      }).pipe(
        Effect.flip,
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(settingsWrites(page)).toHaveLength(2);
    expect(failure.text).toBe(
      "The Session changed while the model and effort were saved.",
    );
    expect(failure.text).not.toMatch(/revision|command id/u);
    expect(failure.detail).toMatch(/it is now 13/u);
  });
});

describe("Session commands", () => {
  it("renames with the title and the revision the page read", async () => {
    const { body, failure, payload } = await refusedRun((target) =>
      renameSession(target, "Fix the flaky test"),
    );
    expect(body).toContain("session.rename");
    expect(payload.payload?.parameters).toMatchObject({
      expectedRevision: "4",
      sessionId: "session_one",
      title: "Fix the flaky test",
    });
    expect(failure.text).toBe("The Session has a newer revision.");
  });

  it("stops with the revision the page read", async () => {
    const { body, payload } = await refusedRun(stopSession);
    expect(body).toContain("session.stop");
    expect(payload.payload?.parameters).toMatchObject({
      expectedRevision: "4",
      sessionId: "session_one",
    });
  });

  it("archives with the revision the page read", async () => {
    const { body, failure, payload } = await refusedRun(archiveSession);
    expect(body).toContain("session.archive");
    expect(payload.payload?.parameters).toMatchObject({
      expectedRevision: "4",
      sessionId: "session_one",
    });
    expect(failure.text).toBe("The Session has a newer revision.");
  });

  it("archives at the revision the Node holds now, after a turn moved it", async () => {
    const page = fakePage((sent) =>
      sent.body.includes("session.show")
        ? succeeded(sent, {
            method: "session.show",
            session: sessionRecord("session_one", { revision: "9" }),
          })
        : failedWith(sent, {
            code: "storage_conflict",
            message: "The Session is still stopping.",
          }),
    );
    const failure = await Effect.runPromise(
      archiveCurrent("session_one").pipe(
        Effect.flip,
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    const archive = page.sent[1]?.body ?? "";
    expect(archive).toContain("session.archive");
    expect(archive).toContain('"expectedRevision":"9"');
    expect(failure.text).toBe("The Session is still stopping.");
  });

  it.each([
    {
      command: () =>
        Effect.asVoid(renameCurrent("session_one", "Ship the fix")),
      fields: { title: "Ship the fix" },
      method: "session.rename",
      name: "renames",
    },
    {
      command: () => Effect.asVoid(pinCurrent("session_one", true)),
      fields: { pinned: true },
      method: "session.pin",
      name: "pins",
    },
    {
      command: () => Effect.asVoid(pinCurrent("session_one", false)),
      fields: { pinned: false },
      method: "session.pin",
      name: "unpins",
    },
    {
      command: () => Effect.asVoid(unarchiveCurrent("session_one")),
      fields: {},
      method: "session.unarchive",
      name: "restores",
    },
    {
      command: () =>
        Effect.asVoid(
          settingsCurrent("session_one", { effort: "high", model: "gpt-next" }),
        ),
      fields: { effort: "high", model: "gpt-next" },
      method: "session.settings.set",
      name: "sets the next turn's model and effort",
    },
    {
      command: () =>
        Effect.asVoid(settingsCurrent("session_one", { effort: "xhigh" })),
      fields: { effort: "xhigh" },
      method: "session.settings.set",
      name: "sets the next turn's effort alone",
    },
    {
      command: () =>
        Effect.asVoid(
          settingsCurrent("session_one", {
            effort: defaultEffort,
            model: "plain",
          }),
        ),
      fields: { effort: defaultEffort, model: "plain" },
      method: "session.settings.set",
      name: "restores default effort with a model change",
    },
  ] as const)(
    "$name at the revision the Node holds now and says why the Node refused",
    async ({ command, fields, method }) => {
      const page = fakePage((sent) =>
        sent.body.includes("session.show")
          ? succeeded(sent, {
              method: "session.show",
              session: sessionRecord("session_one", { revision: "9" }),
            })
          : failedWith(sent, {
              code: "storage_conflict",
              message: "The Session moved on.",
            }),
      );
      const failure = await Effect.runPromise(
        command().pipe(
          Effect.flip,
          Effect.provide(
            Layer.succeed(Connection, makeConnection(page.platform)),
          ),
        ),
      );
      const write = page.sent[1]?.body ?? "{}";
      const parsed = JSON.parse(write) as {
        payload?: { method?: string; parameters?: object };
      };
      expect(parsed.payload?.method).toBe(method);
      expect(parsed.payload?.parameters).toMatchObject({
        expectedRevision: "9",
        sessionId: "session_one",
        ...fields,
      });
      expect(failure.detail ?? failure.text).toBe("The Session moved on.");
    },
  );
});
