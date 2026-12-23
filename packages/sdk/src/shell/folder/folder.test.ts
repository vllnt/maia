import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { MaiaClientError } from "../../request/index.js";

import { pickShellFolder, type ShellFolderInvoke } from "./folder.js";

/** The chooser's answer to a cancel, as the shell sends it. */
const CANCELLED: unknown = JSON.parse('{"path":null}');

/** A shell whose chooser answers `answer`, and the commands the SDK sent it. */
const standIn = (answer: () => Promise<unknown>) => {
  const sent: unknown[][] = [];
  const invoke: ShellFolderInvoke = (...sentArguments) => {
    sent.push(sentArguments);
    return answer();
  };
  return { invoke, sent };
};

/** The error a pick rejects with. */
const failure = async (invoke: ShellFolderInvoke): Promise<MaiaClientError> => {
  try {
    await pickShellFolder(invoke);
  } catch (error: unknown) {
    if (error instanceof MaiaClientError) return error;
    throw error;
  }
  throw new Error("The pick did not reject.");
};

void test("a pick goes to folder_pick once with no parameter and answers the chosen folder", async () => {
  const shell = standIn(() => Promise.resolve({ path: "/code/web" }));
  assert.equal(await pickShellFolder(shell.invoke), "/code/web");
  assert.deepEqual(shell.sent, [["folder_pick"]]);
});

void test("a cancel answers undefined, never a failure", async () => {
  assert.equal(
    await pickShellFolder(standIn(() => Promise.resolve(CANCELLED)).invoke),
    undefined,
  );
});

void test("an answer that is no whole folder record rejects as an invalid response", async () => {
  const answers = [
    undefined,
    {},
    { path: "code/web" },
    { path: "/code\u0000web" },
    { path: `/${"a".repeat(4096)}` },
    { path: 7 },
    "/code/web",
  ];
  const codes = await Promise.all(
    answers.map(async (answer) => {
      const error = await failure(
        standIn(() => Promise.resolve(answer)).invoke,
      );
      return error.code;
    }),
  );
  assert.deepEqual(
    codes,
    answers.map(() => "invalid_response"),
  );
});

/** The code a pick rejects with when the shell refuses with `refusal`, as the webview hands it over. */
const codeOf = async (refusal: unknown) => {
  const error = await failure(
    standIn(() => Effect.runPromise(Effect.fail(refusal))).invoke,
  );
  return error.code;
};

void test("a shell without the command, a busy chooser and a denied window reject with their codes", async () => {
  assert.equal(
    await codeOf("command folder_pick not found"),
    "invalid_request",
  );
  assert.equal(
    await codeOf({ message: "busy", reason: "saturated" }),
    "saturated",
  );
  assert.equal(
    await codeOf({ message: "denied", reason: "request_denied" }),
    "invalid_request",
  );
});
