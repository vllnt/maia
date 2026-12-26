import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { closeApproval } from "../../../approval/index.js";
import { makeObservationCommitSignal } from "../../../storage/journal/index.js";
import { showSession } from "../../storage/index.js";
import { MAX_WAITING_CHILD_WAKES } from "../storage/index.js";

import { parentWakeCommandId, startParentWakes } from "./index.js";
import {
  addChild,
  ask,
  AT,
  CHILD_WORDS,
  makeFamily,
  sender,
  servicesFor,
  settleChildTurn,
  turnsOf,
  wakesOf,
} from "./testing/application.js";

describe("parent wake (SELF-3)", () => {
  it.effect(
    "queues one turn on an opted-in parent for its children's ended turns, naming each child, turn and state alone",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        expect(showSession(database, parent).session.wakeOnChildSettle).toBe(
          true,
        );
        const states = [
          "completed",
          "failed",
          "interrupted",
          "outcome-unknown",
        ] as const;
        const children = [
          child,
          ...states
            .slice(1)
            .map((_, index) =>
              addChild(database, parent, `_c${String(index)}`),
            ),
        ];
        const childTurns = states.map((state, index) =>
          settleChildTurn(database, children[index] ?? "", state),
        );
        yield* sender(database);

        const wakes = turnsOf(database, parent);
        expect(wakes).toEqual([
          expect.objectContaining({
            actorId: `actor_node-automation_parent-wake_${child}`,
            commandId: parentWakeCommandId(childTurns[0] ?? ""),
            state: "queued",
          }),
        ]);
        const text = wakes[0]?.text ?? "";
        states.forEach((state, index) => {
          expect(text).toContain(`Child Session: ${children[index] ?? ""}`);
          expect(text).toContain(`Turn: ${childTurns[index] ?? ""}`);
          expect(text).toContain(`State: ${state}`);
        });
        expect(text).not.toContain(CHILD_WORDS);
        expect(wakesOf(database, parent)).toEqual(
          states.map((turnState) => ({
            outcome: "delivered",
            turnState,
            wakeTurnId: wakes[0]?.turnId,
          })),
        );
        yield* sender(database);
        expect(turnsOf(database, parent)).toHaveLength(1);
        database.close();
      }),
  );

  it.effect(
    "wakes the parent once when a child asks a question, naming the request and never its text",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const approvalId = ask(database, child, "question");
        yield* sender(database);
        yield* sender(database);
        const wakes = turnsOf(database, parent);
        expect(wakes).toHaveLength(1);
        expect(wakes[0]?.text).toContain("A child Session asks a question.");
        expect(wakes[0]?.text).toContain(`Question: ${approvalId}`);
        expect(wakes[0]?.text).toContain("approval_respond");
        expect(wakes[0]?.text).not.toContain(CHILD_WORDS);
        expect(wakesOf(database, parent)).toEqual([
          {
            outcome: "delivered",
            turnState: "",
            wakeTurnId: wakes[0]?.turnId,
          },
        ]);
        database.close();
      }),
  );

  it.effect(
    "wakes the parent once when a child waits on an approval, saying a person decides it",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const approvalId = ask(database, child, "command");
        yield* sender(database);
        const wakes = turnsOf(database, parent);
        expect(wakes).toHaveLength(1);
        expect(wakes[0]?.text).toContain(`Approval: ${approvalId}`);
        expect(wakes[0]?.text).toContain("A person decides it");
        expect(wakes[0]?.text).not.toContain(CHILD_WORDS);
        database.close();
      }),
  );

  it.effect(
    "sends nothing for a question answered or cancelled before its wake went",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const approvalId = ask(database, child, "question");
        closeApproval(database, {
          approvalId,
          now: AT,
          reason: "turn_ended",
          status: "cancelled",
        });
        yield* sender(database);
        expect(turnsOf(database, parent)).toEqual([]);
        expect(wakesOf(database, parent).map(({ outcome }) => outcome)).toEqual(
          ["refused"],
        );
        database.close();
      }),
  );

  it.effect(
    "sends a turn end that coalesced behind a question cancelled before its wake went",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const setState = (state: string) =>
          database
            .prepare("UPDATE sessions SET state = ? WHERE session_id = ?")
            .run(state, parent);
        setState("stopped");
        const approvalId = ask(database, child, "question");
        const childTurn = settleChildTurn(database, child, "failed");
        closeApproval(database, {
          approvalId,
          now: AT,
          reason: "turn_ended",
          status: "cancelled",
        });
        setState("running");

        yield* sender(database);

        const turns = turnsOf(database, parent);
        expect(turns).toHaveLength(1);
        expect(turns[0]?.text).toContain(`Turn: ${childTurn}`);
        expect(turns[0]?.text).not.toContain("Question:");
        expect(wakesOf(database, parent).map(({ outcome }) => outcome)).toEqual(
          ["refused", "delivered"],
        );
        database.close();
      }),
  );

  it.effect(
    "sends a turn end that coalesced behind a wake turn the queue ended before it ran",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        ask(database, child, "question");
        yield* sender(database);
        const [wake] = turnsOf(database, parent);
        const childTurn = settleChildTurn(database, child, "failed");
        database
          .prepare(
            `UPDATE session_turns SET state = 'failed',
              failure_reason = 'turn_rejected' WHERE turn_id = ?`,
          )
          .run(wake?.turnId ?? "");

        yield* sender(database);

        const turns = turnsOf(database, parent);
        expect(turns).toHaveLength(2);
        expect(turns[1]?.text).toContain(`Turn: ${childTurn}`);
        database.close();
      }),
  );

  it.effect(
    "tells the parent to read every child's requests, since the cap leaves a child unnamed",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        ask(database, child, "question");
        yield* sender(database);
        const [wake] = turnsOf(database, parent);
        expect(wake?.text).toContain("a child past the 4 waiting wakes");
        expect(wake?.text).toContain(
          "maia session list --parent <your-session-id>",
        );
        database.close();
      }),
  );

  it.effect(
    "queues only the wake on a parent with a goal: the goal rides on that turn, never on a turn of its own",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        database
          .prepare(
            `INSERT INTO session_goals(session_id, revision, text, digest,
              set_at, updated_at, budget_unit, budget_limit)
            VALUES (?, 1, 'Coordinate the children.', ?, ?, ?, 'turns', 3)`,
          )
          .run(parent, `sha256:${"0".repeat(64)}`, AT, AT);
        settleChildTurn(database, child, "completed");
        ask(database, addChild(database, parent, "_asker"), "question");
        yield* sender(database);
        const turns = turnsOf(database, parent);
        expect(turns).toHaveLength(1);
        expect(turns[0]?.text.startsWith("[Maia parent wake]")).toBe(true);
        expect(turns[0]?.text).not.toContain("maia-goal");
        database.close();
      }),
  );

  it.effect("wakes no parent that opted out", () =>
    Effect.gen(function* () {
      const { child, database, parent } = makeFamily({ optIn: false });
      expect(
        showSession(database, parent).session.wakeOnChildSettle,
      ).toBeUndefined();
      settleChildTurn(database, child, "completed");
      settleChildTurn(database, child, "failed");
      yield* sender(database);
      expect(turnsOf(database, parent)).toEqual([]);
      expect(wakesOf(database, parent)).toEqual([]);
      database.close();
    }),
  );

  it.effect(
    "never wakes twice after a restart, even when the Node stopped between the send and its mark",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        settleChildTurn(database, child, "completed");
        yield* sender(database);
        const [first] = turnsOf(database, parent);
        // The mark the stopped Node never wrote.
        database
          .prepare(
            "UPDATE trigger_fires SET outcome = 'pending', wake_turn_id = NULL",
          )
          .run();

        const restarted = sender(database);
        yield* restarted;
        yield* restarted;

        expect(turnsOf(database, parent)).toEqual([first]);
        expect(wakesOf(database, parent)).toEqual([
          {
            outcome: "delivered",
            turnState: "completed",
            wakeTurnId: first?.turnId,
          },
        ]);
        database.close();
      }),
  );

  it.effect(
    "never wakes twice when a new wake arrives between a send and its mark: the sent batch keeps its turn, the new one gets the next",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        settleChildTurn(database, child, "completed");
        yield* sender(database);
        const [first] = turnsOf(database, parent);
        database
          .prepare(
            "UPDATE trigger_fires SET outcome = 'pending', wake_turn_id = NULL",
          )
          .run();
        ask(database, addChild(database, parent, "_late"), "question");

        yield* sender(database);
        yield* sender(database);

        const turns = turnsOf(database, parent);
        expect(turns).toHaveLength(2);
        expect(turns[0]).toEqual(first);
        expect(turns[1]?.text).toContain("Question:");
        expect(turns[1]?.text).not.toContain("Turn:");
        database.close();
      }),
  );

  it.effect(
    "coalesces a child's later events while its wake waits and caps the parent's waiting wakes of every reason",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        settleChildTurn(database, child, "completed");
        ask(database, child, "question");
        const others = Array.from(
          { length: MAX_WAITING_CHILD_WAKES },
          (_, index) => addChild(database, parent, `_other_${String(index)}`),
        );
        others.forEach((other, index) => {
          if (index % 2 === 0) ask(database, other, "command");
          else settleChildTurn(database, other, "failed");
        });
        expect(wakesOf(database, parent).map(({ outcome }) => outcome)).toEqual(
          [
            "pending",
            "coalesced",
            ...Array.from(
              { length: MAX_WAITING_CHILD_WAKES - 1 },
              () => "pending",
            ),
            "capped",
          ],
        );
        yield* sender(database);
        expect(turnsOf(database, parent)).toHaveLength(1);

        // The queued wake still waits, so the cap holds a later end too.
        settleChildTurn(
          database,
          addChild(database, parent, "_after"),
          "failed",
        );
        yield* sender(database);
        expect(turnsOf(database, parent)).toHaveLength(1);
        expect(wakesOf(database, parent).at(-1)?.outcome).toBe("capped");
        database.close();
      }),
  );

  it.effect("delivers a wake once the journal commits the child's end", () =>
    Effect.gen(function* () {
      const { child, database, parent } = makeFamily({ optIn: true });
      const signal = yield* makeObservationCommitSignal(database);
      yield* Effect.forkScoped(startParentWakes(servicesFor(database), signal));
      yield* Effect.yieldNow;
      settleChildTurn(database, child, "completed");
      const delivered = Effect.suspend(() =>
        turnsOf(database, parent).length === 1
          ? Effect.void
          : Effect.fail("not yet"),
      );
      yield* delivered.pipe(
        Effect.tapError(() => Effect.yieldNow),
        Effect.retry({ times: 200 }),
      );
      expect(turnsOf(database, parent)).toHaveLength(1);
    }).pipe(Effect.scoped),
  );
});
