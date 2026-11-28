import { Effect, Layer, Option, Result } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";
import { routineOf } from "../testing/records";

import { findRoutine, previewRoutine, toggleRoutine } from "./commands";
import { routineReview, toggleReceipt } from "./reviews";

const ROUTINE_ID = `routine_${"d".repeat(32)}`;
/** The Routine as the Node holds it now: revision 5, newer than any list the page read. */
const CURRENT = {
  ...routineOf(
    { everyMinutes: 60, startsAt: "2026-11-23T00:00:00.000Z" },
    { revision: "5" },
  ),
  id: ROUTINE_ID,
};

const payloadOf = (sent: Sent): object => {
  const payload: unknown = Reflect.get(JSON.parse(sent.body), "payload");
  if (typeof payload !== "object" || payload === null)
    throw new Error("The page sent no payload.");
  return payload;
};
const methodOf = (sent: Sent) => String(Reflect.get(payloadOf(sent), "method"));

/** A Node that shows the current Routine and refuses the change, so the test reads what the page asked. */
const run = async (
  program: Effect.Effect<unknown, { readonly text: string }, Connection>,
) => {
  const page = fakePage((sent) =>
    methodOf(sent) === "routine.show"
      ? succeeded(sent, { fires: [], method: "routine.show", routine: CURRENT })
      : failedWith(sent, { code: "storage_conflict", message: "Stop here." }),
  );
  const failure = await Effect.runPromise(
    program.pipe(
      Effect.flip,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  const change = page.sent[1];
  if (change === undefined) throw new Error("The page sent no change.");
  return {
    failure,
    method: methodOf(change),
    parameters: Reflect.get(payloadOf(change), "parameters"),
  };
};

describe("Routine changes", () => {
  it("resumes at the revision the Node holds now", async () => {
    const { failure, method, parameters } = await run(
      toggleRoutine(ROUTINE_ID, "resume"),
    );
    expect(method).toBe("routine.resume");
    expect(parameters).toMatchObject({
      expectedRevision: "5",
      routineId: ROUTINE_ID,
    });
    expect(failure.text).toBe("Stop here.");
  });

  it("asks for a preview before a run now or a disable", async () => {
    const run_ = await run(previewRoutine(ROUTINE_ID, "run"));
    expect(run_.method).toBe("routine.run.preview");
    const disable = await run(previewRoutine(ROUTINE_ID, "disable"));
    expect(disable.method).toBe("routine.disable.preview");
  });
});

describe("Routine change words", () => {
  const preview = {
    actorId: "actor_operator",
    commandId: "command_one",
    expectedRevision: "5",
    expiresAt: "2026-11-23T08:10:00.000Z",
    inputDigest: `sha256:${"c".repeat(64)}`,
    issuedAt: "2026-11-23T08:00:00.000Z",
    name: "Nightly check",
    proof: "p".repeat(43),
    routineId: ROUTINE_ID,
  };

  it("says a disable is for good and points to pause", () => {
    const review = routineReview({
      ...preview,
      method: "routine.disable.preview",
    });
    expect(review.description).toContain("cannot be undone");
    expect(review.description).toContain("pause it instead");
  });

  it("quotes the Node's receipt for a pause", () => {
    expect(
      toggleReceipt({
        delivery: "new",
        receipt: { receiptId: "receipt_two" },
        routine: { ...CURRENT, state: "paused" },
      }),
    ).toBe("Nightly check is paused. Receipt receipt_two.");
  });
});

/** Finds a Routine on a Node that answers with `answer`; `sent` counts the requests. */
const find = async (
  routineId: string,
  answer: Parameters<typeof fakePage>[0],
) => {
  const page = fakePage(answer);
  const found = await Effect.runPromise(
    findRoutine(routineId).pipe(
      Effect.result,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  return { found, sent: page.sent.length };
};

describe("the Routine an address names", () => {
  it("is none when the Node holds no Routine of that id", async () => {
    const { found } = await find(ROUTINE_ID, (sent) =>
      failedWith(
        sent,
        { code: "resource_not_found", message: "No such Routine." },
        404,
      ),
    );
    expect(found).toStrictEqual(Result.succeed(Option.none()));
  });

  it("is none, with nothing sent, for an id no Routine can have", async () => {
    const { found, sent } = await find("no-such-routine", (request) =>
      succeeded(request, {}),
    );
    expect(found).toStrictEqual(Result.succeed(Option.none()));
    expect(sent).toBe(0);
  });

  it("fails as the Node's fault for any other refusal", async () => {
    const { found } = await find(ROUTINE_ID, (sent) =>
      failedWith(sent, { code: "role_denied", message: "No." }, 403),
    );
    expect(found).toStrictEqual(Result.fail("denied"));
  });
});
