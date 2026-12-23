import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { MaiaClientError } from "../../request/index.js";

import {
  MAX_SHELL_BADGE_COUNT,
  setShellBadge,
  type ShellBadgeInvoke,
} from "./badge.js";

/** A shell that answers `answer`, and the commands the SDK sent it. */
const standIn = (answer: () => Promise<unknown> = () => Promise.resolve()) => {
  const sent: unknown[][] = [];
  const invoke: ShellBadgeInvoke = (...sentArguments) => {
    sent.push(sentArguments);
    return answer();
  };
  return { invoke, sent };
};

/** A shell that refuses the command with `refusal`, as the webview hands it over. */
const refused = (refusal: unknown) =>
  standIn(() => Effect.runPromise(Effect.fail(refusal))).invoke;

/** The code a badge call rejects with. */
const codeOf = async (invoke: ShellBadgeInvoke, count: number) => {
  try {
    await setShellBadge(invoke, count);
  } catch (error: unknown) {
    if (error instanceof MaiaClientError) return error.code;
    throw error;
  }
  throw new Error("The badge call did not reject.");
};

void test("a count goes to shell_badge_set once, zero clears it and a large one is sent as the bound", async () => {
  const shell = standIn();
  await setShellBadge(shell.invoke, 3);
  await setShellBadge(shell.invoke, 0);
  await setShellBadge(shell.invoke, MAX_SHELL_BADGE_COUNT + 1);
  assert.deepEqual(shell.sent, [
    ["shell_badge_set", { count: 3 }],
    ["shell_badge_set", { count: 0 }],
    ["shell_badge_set", { count: MAX_SHELL_BADGE_COUNT }],
  ]);
});

void test("a count that is not a whole number from zero rejects before the shell hears of it", async () => {
  const shell = standIn();
  const codes = await Promise.all(
    [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY].map((count) =>
      codeOf(shell.invoke, count),
    ),
  );
  assert.deepEqual(codes, [
    "invalid_request",
    "invalid_request",
    "invalid_request",
    "invalid_request",
  ]);
  assert.deepEqual(shell.sent, []);
});

void test("a denied window and a shell without the command reject", async () => {
  assert.equal(
    await codeOf(refused({ message: "denied", reason: "request_denied" }), 1),
    "invalid_request",
  );
  assert.equal(
    await codeOf(refused("command shell_badge_set not found"), 1),
    "transport_failure",
  );
});
