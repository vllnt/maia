import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { LocalNodeRequestPayload } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeApprovalService } from "../approval/index.js";
import { makePrincipalDatabaseOperations } from "../principal/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { commitCommand } from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import {
  deniedProposalDecision,
  proposeBotChange,
  readConfirmation,
  requireDecidable,
} from "./confirmation.js";
import { makeInboxService } from "./service.js";
import { INBOX_PERSON_PRINCIPAL, readInboxItem } from "./store.js";

// B4: a bot's change waits for the person who added the bot. These tests run
// the store and the inbox service over a migrated in-memory database; the
// operation a confirmation runs is a stub that commits the receipt the real
// operation would, so the test reads both receipts.

const PERSON = INBOX_PERSON_PRINCIPAL;
const NOW = "2026-11-26T10:00:00.000Z";
const SESSION = "session_b4";
const ARCHIVE = {
  commandId: "command_bot_archive",
  expectedRevision: "3",
  sessionId: SESSION,
} as const;

const failureCode = <TValue>(effect: Effect.Effect<TValue, NodeRuntimeError>) =>
  Effect.map(Effect.flip(effect), (error) => error.code);

const thrown = (run: () => unknown): { code?: string; message?: string } => {
  try {
    run();
  } catch (error) {
    return error as { code?: string; message?: string };
  }
  return {};
};
const thrownCode = (run: () => unknown) => thrown(run).code ?? "none";

const makeMint = () => {
  let counter = 0;
  return {
    id: () => `principal_${String((counter += 1))}`,
    secret: () => Buffer.alloc(32, (counter += 1)).toString("base64url"),
  };
};

/** A person adds one operator bot; the inbox service runs `ran` for every confirmed proposal. */
const setup = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse(NOW) + 1000);
  const database = makeSessionTestDatabase();
  const semaphore = yield* Semaphore.make(1);
  const principals = makePrincipalDatabaseOperations(
    database,
    semaphore,
    makeMint(),
  );
  const preview = yield* principals.previewPrincipal(PERSON, {
    change: { kind: "create", name: "front-desk", role: "operator" },
    commandId: "command_add_bot",
  });
  const { principalId } = yield* principals.confirmPrincipal(PERSON, preview);
  const approvals = makeApprovalService({ database, semaphore });
  const inbox = makeInboxService({ approvals, database, semaphore });
  const bot = { principalId, role: "operator" as const };
  return { bot, database, inbox, principals };
});

type Setup = Effect.Success<typeof setup>;

const propose = (
  database: DatabaseSync,
  bot: Setup["bot"],
  {
    operation = "session.archive",
    parameters = ARCHIVE,
  }: {
    readonly operation?: string;
    readonly parameters?: Readonly<Record<string, unknown>>;
  } = {},
) =>
  inImmediateTransaction(database, () =>
    proposeBotChange(database, { bot, now: NOW, operation, parameters }),
  );

/**
 * What the operation stub saw, and the receipt it committed as `actorId`, the
 * person unless a test says otherwise. `carried: false` answers as an
 * operation whose result holds no `receipt` does (`node.update.pause`).
 */
const makeRun = (
  database: DatabaseSync,
  actorId: string = PERSON,
  { carried = true }: { readonly carried?: boolean } = {},
) => {
  const ran: LocalNodeRequestPayload[] = [];
  const run = (request: LocalNodeRequestPayload) =>
    Effect.sync(() => {
      ran.push(request);
      const { commandId } = request.parameters as { commandId: string };
      const persisted = commitCommand(
        database,
        {
          actorId,
          aggregateId: `terminal_${commandId}`,
          aggregateType: "terminal",
          commandId,
          eventPayloadJson: "{}",
          eventType: "terminal.create.recorded",
          expectedRevision: 0n,
          method: request.method,
          requestDigest: "a".repeat(64),
          resultJson: "{}",
          targetId: SESSION,
          targetType: "session",
        },
        NOW,
      );
      if (!carried) return { method: request.method };
      return {
        receipt: {
          actorId: persisted.actorId,
          aggregateRevision: persisted.aggregateRevision,
          commandId,
          createdAt: persisted.createdAt,
          eventCursor: persisted.eventCursor,
          method: persisted.method,
          receiptId: persisted.receiptId,
          schemaVersion: 1,
          state: "succeeded",
          target: { id: SESSION, type: "session" },
          updatedAt: persisted.createdAt,
        },
      };
    });
  return { ran, run };
};

const receipts = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT method, actor_id AS actorId, proposed_by AS proposedBy FROM command_receipts WHERE method <> 'node.principal.confirm' ORDER BY rowid",
    )
    .all()
    .map((row) => ({ ...row }));

describe("bot proposals (B4)", () => {
  it.effect(
    "stores a bot's change as a confirmation item for the person who added the bot, and runs nothing",
    () =>
      Effect.gen(function* () {
        const { bot, database } = yield* setup;
        const required = propose(database, bot);
        expect(required).toMatchObject({
          confirmation: { by: "person" },
          operation: "session.archive",
          preview: {
            revision: "3",
            targets: [{ id: SESSION, type: "session" }],
          },
          principalId: bot.principalId,
          status: "confirmation_required",
        });
        // The Node derives the command ID from the item, so the receipt is this proposal's alone.
        expect(required.preview.input).toEqual({
          ...ARCHIVE,
          commandId: `command_${required.confirmation.itemId.slice(6)}`,
        });
        expect(
          database
            .prepare(
              "SELECT principal_id AS principalId, kind, state, session_id AS sessionId FROM inbox_items",
            )
            .all()
            .map((row) => ({ ...row })),
        ).toEqual([
          {
            kind: "confirmation",
            principalId: PERSON,
            sessionId: SESSION,
            state: "open",
          },
        ]);
        expect(receipts(database)).toEqual([]);
        expect(
          readConfirmation(database, required.confirmation.itemId, NOW),
        ).toMatchObject({
          principalId: bot.principalId,
          principalName: "front-desk",
        });
        expect(
          readInboxItem(database, required.confirmation.itemId, NOW),
        ).toMatchObject({ botName: "front-desk", kind: "confirmation" });
      }),
  );

  it.effect("pins the digests a person confirms", () =>
    Effect.gen(function* () {
      const { bot, database } = yield* setup;
      const { confirmation, preview } = propose(database, bot);
      // A change to what the digest binds, or how, changes these values.
      expect(confirmation.itemId).toBe(
        "inbox_c3b5c9d9288c5140d9e7890c26666f46",
      );
      expect(preview.expiresAt).toBe("2026-11-27T10:00:00.000Z");
      expect(preview.inputDigest).toBe(
        "68393ea5141c46dee32c14cc74876783e6a65f0f7a1088212ec705b6140e2faf",
      );
      expect(preview.requestDigest).toBe(
        "sha256:4e861cb7af48a4b41f05848a0cec247bc069acd3aaf600b2021191ae1b6a9c3c",
      );
    }),
  );

  it.effect(
    "finds its proposal again on a retry and refuses another input under the same command ID",
    () =>
      Effect.gen(function* () {
        const { bot, database } = yield* setup;
        const first = propose(database, bot);
        expect(propose(database, bot)).toEqual(first);
        expect(
          thrownCode(() =>
            propose(database, bot, {
              parameters: { ...ARCHIVE, expectedRevision: "4" },
            }),
          ),
        ).toBe("storage_conflict");
        expect(
          database.prepare("SELECT count(*) AS n FROM inbox_items").get(),
        ).toEqual({ n: 1 });
      }),
  );

  it.effect(
    "refuses a Session wider than the bot's role and a revoked bot, and stores nothing",
    () =>
      Effect.gen(function* () {
        const { bot, database, principals } = yield* setup;
        const wider = {
          commandId: "command_bot_create",
          executor: "claude-code",
          expectedRevision: "0",
          hostAuthority: true,
          permission: "bypassPermissions",
          workspaceId: "workspace_01",
        };
        // Host authority alone, a permission mode alone, and both, each refused.
        const { hostAuthority, permission, ...within } = wider;
        [
          { ...within, hostAuthority },
          { ...within, permission },
          wider,
        ].forEach((parameters) => {
          expect(
            thrownCode(() =>
              propose(database, bot, {
                operation: "session.create",
                parameters,
              }),
            ),
          ).toBe("role_denied");
        });
        const revoke = yield* principals.previewPrincipal(PERSON, {
          change: { kind: "revoke", principalId: bot.principalId },
          commandId: "command_revoke_bot",
        });
        yield* principals.confirmPrincipal(PERSON, revoke);
        expect(thrownCode(() => propose(database, bot))).toBe(
          "authentication_failed",
        );
        expect(
          database
            .prepare("SELECT count(*) AS n FROM inbox_confirmations")
            .get(),
        ).toEqual({ n: 0 });
      }),
  );

  it.effect(
    "runs a confirmed proposal as the person once, and both receipts name the person and the bot",
    () =>
      Effect.gen(function* () {
        const { bot, database, inbox } = yield* setup;
        const { confirmation, preview } = propose(database, bot);
        const { ran, run } = makeRun(database);
        const answer = {
          commandId: "command_person_confirm",
          decision: "approve",
          itemId: confirmation.itemId,
          requestDigest: preview.requestDigest,
        } as const;
        const decided = yield* inbox.respond(PERSON, answer, run);
        expect(ran).toEqual([
          { method: "session.archive", parameters: preview.input },
        ]);
        expect(decided).toMatchObject({
          confirmation: {
            principalId: bot.principalId,
            resolution: { actorId: PERSON },
            status: "confirmed",
          },
          executed: {
            actorId: PERSON,
            method: "session.archive",
            proposedBy: bot.principalId,
          },
          item: { state: "settled" },
          receipt: {
            actorId: PERSON,
            method: "inbox.respond",
            proposedBy: bot.principalId,
          },
        });
        expect(receipts(database)).toEqual([
          {
            actorId: PERSON,
            method: "session.archive",
            proposedBy: bot.principalId,
          },
          {
            actorId: PERSON,
            method: "inbox.respond",
            proposedBy: bot.principalId,
          },
        ]);
        // A replay returns the decision, still naming the bot, and runs nothing again.
        expect(yield* inbox.respond(PERSON, answer, run)).toMatchObject({
          delivery: "duplicate",
          receipt: { actorId: PERSON, proposedBy: bot.principalId },
        });
        expect(ran).toHaveLength(1);
        expect(
          yield* failureCode(
            inbox.respond(
              PERSON,
              { ...answer, commandId: "command_person_again" },
              run,
            ),
          ),
        ).toBe("approval_closed");
      }),
  );

  it.effect(
    "refuses a bot's confirmation, another proposal's digest, an answer and an expired proposal; a denial runs nothing",
    () =>
      Effect.gen(function* () {
        const { bot, database, inbox } = yield* setup;
        const { confirmation, preview } = propose(database, bot);
        const { ran, run } = makeRun(database);
        const answer = {
          commandId: "command_person_decide",
          decision: "approve",
          itemId: confirmation.itemId,
          requestDigest: preview.requestDigest,
        } as const;
        // A bot never decides, even through the store the inbox runs on.
        expect(
          thrownCode(() =>
            requireDecidable(database, {
              actorId: bot.principalId,
              now: NOW,
              parameters: answer,
            }),
          ),
        ).toBe("role_denied");
        expect(
          thrown(() =>
            database
              .prepare(
                "UPDATE inbox_confirmations SET status = 'confirmed', resolved_by = ?, resolved_at = ?",
              )
              .run(bot.principalId, NOW),
          ).message,
        ).toMatch(/CHECK constraint|never decides/u);
        expect(
          yield* failureCode(
            inbox.respond(
              PERSON,
              { ...answer, requestDigest: `sha256:${"0".repeat(64)}` },
              run,
            ),
          ),
        ).toBe("approval_request_changed");
        expect(
          yield* failureCode(
            inbox.respond(
              PERSON,
              { ...answer, answer: "yes", decision: "answer" },
              run,
            ),
          ),
        ).toBe("frame_invalid");
        expect(
          thrownCode(() =>
            requireDecidable(database, {
              actorId: PERSON,
              now: "2026-11-27T10:00:00.000Z",
              parameters: answer,
            }),
          ),
        ).toBe("approval_expired");
        expect(
          yield* failureCode(
            inbox.settle(PERSON, {
              commandId: "command_person_settle",
              expectedRevision: "1",
              itemId: confirmation.itemId,
            }),
          ),
        ).toBe("frame_invalid");
        const denied = yield* inbox.respond(
          PERSON,
          { ...answer, decision: "deny" },
          run,
        );
        expect(ran).toEqual([]);
        expect(denied).toMatchObject({
          confirmation: { status: "denied" },
          receipt: { actorId: PERSON, proposedBy: bot.principalId },
        });
        expect(denied).not.toHaveProperty("executed");
      }),
  );

  it.effect(
    "keeps a person's reason for a denial on the proposal and its receipt, and leads the proposal's command ID to that decision",
    () =>
      Effect.gen(function* () {
        const { bot, database, inbox } = yield* setup;
        const { confirmation, preview } = propose(database, bot);
        const proposalCommand = String(preview.input.commandId);
        const reason = "Not now: the docs stay.";
        const { ran, run } = makeRun(database);
        const denied = yield* inbox.respond(
          PERSON,
          {
            commandId: "command_person_deny",
            decision: "deny",
            itemId: confirmation.itemId,
            reason,
            requestDigest: preview.requestDigest,
          },
          run,
        );
        expect(ran).toEqual([]);
        expect(denied).toMatchObject({
          confirmation: {
            resolution: { actorId: PERSON, reason },
            status: "denied",
          },
        });
        expect(
          readConfirmation(database, confirmation.itemId, NOW)?.resolution,
        ).toMatchObject({ actorId: PERSON, reason });
        const decision = deniedProposalDecision(database, proposalCommand);
        expect(decision).toMatchObject({
          commandId: "command_person_deny",
          result: {
            actorId: PERSON,
            method: "inbox.respond",
            proposedBy: bot.principalId,
            targetId: confirmation.itemId,
          },
        });
        expect(JSON.parse(decision?.result.resultJson ?? "{}")).toEqual({
          itemId: confirmation.itemId,
          reason,
          status: "denied",
        });
        // A command ID no proposal derived, or a person's own, leads nowhere.
        expect(deniedProposalDecision(database, "command_person_deny")).toBe(
          undefined,
        );
        expect(
          deniedProposalDecision(database, `command_${"0".repeat(32)}`),
        ).toBe(undefined);
      }),
  );

  it.effect(
    "leads a confirmed proposal's command ID to no denial, and keeps no reason without one",
    () =>
      Effect.gen(function* () {
        const { bot, database, inbox } = yield* setup;
        const first = propose(database, bot);
        const proposalCommand = String(first.preview.input.commandId);
        // While it waits, the proposal's command ID leads nowhere: no decision exists.
        expect(deniedProposalDecision(database, proposalCommand)).toBe(
          undefined,
        );
        const { run } = makeRun(database);
        yield* inbox.respond(
          PERSON,
          {
            commandId: "command_person_approve",
            decision: "approve",
            itemId: first.confirmation.itemId,
            requestDigest: first.preview.requestDigest,
          },
          run,
        );
        expect(deniedProposalDecision(database, proposalCommand)).toBe(
          undefined,
        );
        const second = propose(database, bot, {
          parameters: { ...ARCHIVE, commandId: "command_bot_archive_2" },
        });
        yield* inbox.respond(
          PERSON,
          {
            commandId: "command_person_deny_2",
            decision: "deny",
            itemId: second.confirmation.itemId,
            requestDigest: second.preview.requestDigest,
          },
          run,
        );
        expect(
          readConfirmation(database, second.confirmation.itemId, NOW)
            ?.resolution,
        ).not.toHaveProperty("reason");
        expect(
          deniedProposalDecision(
            database,
            String(second.preview.input.commandId),
          )?.commandId,
        ).toBe("command_person_deny_2");
      }),
  );

  it.effect(
    "names the bot on the receipt of a confirmed operation whose result carries none, and links it to the proposal",
    () =>
      Effect.gen(function* () {
        const { bot, database, inbox } = yield* setup;
        const { confirmation, preview } = propose(database, bot, {
          operation: "node.update.pause",
          parameters: { commandId: "command_bot_pause" },
        });
        const { run } = makeRun(database, PERSON, { carried: false });
        const decided = yield* inbox.respond(
          PERSON,
          {
            commandId: "command_person_pause",
            decision: "approve",
            itemId: confirmation.itemId,
            requestDigest: preview.requestDigest,
          },
          run,
        );
        expect(decided).toMatchObject({
          confirmation: {
            resolution: { executedReceiptId: expect.any(String) },
          },
          executed: {
            actorId: PERSON,
            commandId: preview.input.commandId,
            method: "node.update.pause",
            proposedBy: bot.principalId,
          },
        });
        expect(receipts(database)).toEqual([
          {
            actorId: PERSON,
            method: "node.update.pause",
            proposedBy: bot.principalId,
          },
          {
            actorId: PERSON,
            method: "inbox.respond",
            proposedBy: bot.principalId,
          },
        ]);
      }),
  );

  it.effect(
    "refuses to settle a proposal whose operation ran for another principal, and records no decision",
    () =>
      Effect.gen(function* () {
        const { bot, database, inbox } = yield* setup;
        const { confirmation, preview } = propose(database, bot);
        // The stub's receipt names the bot, as an operation that ran as the
        // wrong principal would: the decision must not record it as the person's.
        const { run } = makeRun(database, bot.principalId);
        expect(
          yield* failureCode(
            inbox.respond(
              PERSON,
              {
                commandId: "command_person_decide",
                decision: "approve",
                itemId: confirmation.itemId,
                requestDigest: preview.requestDigest,
              },
              run,
            ),
          ),
        ).toBe("internal_error");
        expect(
          database
            .prepare("SELECT status FROM inbox_confirmations WHERE item_id = ?")
            .get(confirmation.itemId)?.status,
        ).toBe("pending");
        expect(
          receipts(database).filter(({ method }) => method === "inbox.respond"),
        ).toEqual([]);
      }),
  );

  it.effect(
    "refuses to settle an approved proposal whose operation left no receipt, and records no decision",
    () =>
      Effect.gen(function* () {
        const { bot, database, inbox } = yield* setup;
        const { confirmation, preview } = propose(database, bot, {
          operation: "session.command.send",
          parameters: { ...ARCHIVE, command: "compact" },
        });
        // The operation answers without a receipt and commits none, as one
        // that previewed its change and stopped does: nothing ran.
        const ran: string[] = [];
        const run = (request: LocalNodeRequestPayload) =>
          Effect.sync(() => {
            ran.push(request.method);
            return { method: request.method, outcome: "preview" };
          });
        const refused = yield* Effect.flip(
          inbox.respond(
            PERSON,
            {
              commandId: "command_person_decide",
              decision: "approve",
              itemId: confirmation.itemId,
              requestDigest: preview.requestDigest,
            },
            run,
          ),
        );
        expect([ran, refused.code, refused.message]).toEqual([
          ["session.command.send"],
          "internal_error",
          "The confirmed operation left no receipt, so the proposal stays open.",
        ]);
        expect(
          database
            .prepare(
              "SELECT c.status AS status, i.state AS state FROM inbox_confirmations c JOIN inbox_items i ON i.item_id = c.item_id WHERE c.item_id = ?",
            )
            .get(confirmation.itemId),
        ).toEqual({ state: "open", status: "pending" });
        expect(receipts(database)).toEqual([]);
      }),
  );
});
