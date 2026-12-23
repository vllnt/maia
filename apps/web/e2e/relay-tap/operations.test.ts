import { describe, expect, it } from "vitest";

import {
  type AnsweredOperation,
  errorsBeyondRecovered,
  failedOperationLog,
} from "./operations.ts";

const send = (status: number, commandId = "command_01") => ({
  body: {
    payload: {
      method: "turn.send",
      parameters: { commandId, expectedRevision: "6", sessionId: "s" },
    },
  },
  status,
});

/** The console line the browser logs for an operation the Node answered with this status. */
const logged = (status: number) =>
  `Failed to load resource: the server responded with a status of ${String(status)} (Conflict) (https://127.0.0.1:1/panel/api/operations)`;

/** The failures a page leaves once it has these answers, in order. */
const failuresAfter = (answers: readonly AnsweredOperation[]) => {
  const log = failedOperationLog();
  answers.forEach(log.note);
  return log.failed;
};

describe("the failed Node operations a page leaves", () => {
  it("drops a send refused at a stale revision once the page's retry of the same command succeeds", () => {
    expect(failuresAfter([send(409), send(200)])).toEqual([]);
  });

  it("keeps a refused send no retry of the same command recovered", () => {
    expect(failuresAfter([send(409)])).toEqual(["turn.send 409"]);
    expect(failuresAfter([send(409), send(200, "command_02")])).toEqual([
      "turn.send 409",
    ]);
  });

  it("forgives the browser's line for a recovered refusal, and only that one", () => {
    const log = failedOperationLog();
    [send(409), send(200), send(409, "command_02")].forEach(log.note);
    expect(log.recovered).toEqual(["turn.send 409"]);
    expect(
      errorsBeyondRecovered(
        [logged(409), logged(409), logged(500), "Uncaught boom"],
        log.recovered,
      ),
    ).toEqual([logged(409), logged(500), "Uncaught boom"]);
  });

  it("keeps every other failure, a retried one included", () => {
    expect(failuresAfter([send(500), send(200)])).toEqual(["turn.send 500"]);
    expect(
      failuresAfter([
        {
          body: { payload: { method: "session.history.read" } },
          status: 500,
        },
        { body: "not an envelope", status: 502 },
      ]),
    ).toEqual(["session.history.read 500", "unknown 502"]);
  });
});
