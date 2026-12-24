import { Effect, Schedule, Semaphore } from "effect";

import {
  type ApprovalServiceInput,
  makeApprovalService,
} from "../../../approval/index.js";
import {
  insertSession,
  openPortLeaseDatabase,
} from "../../../testing/port-lease-database.js";
import { openCodexConversation } from "../session/index.js";

import { activation, connection, received, setup } from "./session-fixture.js";

/** A coding Session whose requests wait in the Node's real approval store. */
/** The Node connection a fixture opens, as the stores read it. */
export type FixtureDatabase = ReturnType<typeof openPortLeaseDatabase>;

export const askingConversation = async (
  mode: string,
  rules?: (database: FixtureDatabase) => ApprovalServiceInput["rules"],
) => {
  const { dependencies, harness } = await setup(mode);
  const database = openPortLeaseDatabase();
  insertSession(database, "session_codex");
  const approvals = makeApprovalService({
    database,
    ...(rules === undefined ? {} : { rules: rules(database) }),
    semaphore: Effect.runSync(Semaphore.make(1)),
  });
  return {
    activation: { ...activation(harness.root), access: "write" as const },
    approvals,
    database,
    dependencies: { ...dependencies, approvals },
    harness,
  };
};

export type Asking = Awaited<ReturnType<typeof askingConversation>>;

export const pendingIn = (asking: Asking) =>
  Effect.gen(function* () {
    const listed = yield* asking.approvals.list({ limit: 10 });
    const [first] = listed.items;
    if (first === undefined) return yield* Effect.fail("none pending");
    return first;
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("10 millis"), times: 500 }),
    Effect.orDie,
  );

/** Prompts once; `decide` answers the request the turn raised, or an interrupt ends the turn. */
export const askedTurn = (
  asking: Asking,
  decide: (
    approval: Effect.Success<ReturnType<typeof pendingIn>>,
  ) => Effect.Effect<unknown, unknown>,
  options: { readonly interrupt?: boolean } = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const conversation = yield* openCodexConversation({
          activation: asking.activation,
          dependencies: asking.dependencies,
        });
        const run = yield* conversation.prompt({
          message: "do it",
          requestId: "codex.turn.ask",
          turnId: "turn_ask",
        });
        const approval = yield* pendingIn(asking);
        yield* Effect.orDie(decide(approval));
        if (options.interrupt === true)
          yield* Effect.orDie(run.interrupt ?? Effect.void);
        const settled = yield* Effect.result(run.settled);
        return { approval, settled: settled._tag };
      }),
    ),
  );

export const replyTo = async (asking: Asking) => {
  const messages = await received(asking.harness.log);
  return messages.find(
    (message) => (message as { id?: unknown }).id === "server_1",
  );
};

/** Prompts once and lets the turn settle with nobody answering its request. */
export const unansweredTurn = (asking: Asking, name: string) =>
  Effect.runPromise(
    Effect.scoped(
      openCodexConversation({
        activation: asking.activation,
        dependencies: asking.dependencies,
      }).pipe(
        Effect.flatMap((conversation) =>
          conversation.prompt({
            message: "do it",
            requestId: `codex.turn.${name}`,
            turnId: `turn_${name}`,
          }),
        ),
        Effect.flatMap((run) => run.settled),
      ),
    ),
  );

/** A request Maia never holds: what the worker got back and what a person saw. */
export const declinedRequest = async (mode: string) => {
  const asking = await askingConversation(mode);
  const settled = await unansweredTurn(asking, mode);
  const listed = await Effect.runPromise(
    asking.approvals.list({ limit: 10, pendingOnly: false }),
  );
  return {
    held: listed.items.length,
    reply: await replyTo(asking),
    text: settled.responseText,
  };
};

/** The same, on a host-authority Session: the user's own Codex on a system-default account, with no Maia profile under it. */
export const hostAsking = async (
  mode: string,
  rules?: Parameters<typeof askingConversation>[1],
) => {
  const asking = await askingConversation(mode, rules);
  return {
    ...asking,
    activation: { ...asking.activation, hostAuthority: {} },
    dependencies: {
      ...asking.dependencies,
      readConnection: () =>
        Effect.succeed({
          ...connection(asking.harness.root),
          configRoot: { kind: "system-default" as const },
        }),
    },
  };
};
